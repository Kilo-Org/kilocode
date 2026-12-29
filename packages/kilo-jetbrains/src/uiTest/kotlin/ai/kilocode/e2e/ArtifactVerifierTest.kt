package ai.kilocode.e2e

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ArtifactVerifierTest {
    private fun sha(bytes: ByteArray) =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun zip(entries: Map<String, ByteArray>): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            for ((name, bytes) in entries) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(bytes)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private data class Fixture(
        val pkg: ArtifactVerifier.Package,
        val plugin: Path,
        val cli: Path,
        val modules: Map<String, ByteArray>,
    )

    private fun fixture(dir: Path): Fixture {
        val cli = "cli-archive".toByteArray()
        val backendJar = zip(mapOf("kilo-cli.zip" to cli))
        val modules = mapOf(
            "lib/kilo.jetbrains-7.2.1.jar" to "root-jar".toByteArray(),
            "lib/modules/kilo.jetbrains.frontend.jar" to "frontend-jar".toByteArray(),
            "lib/modules/kilo.jetbrains.backend.jar" to backendJar,
        )
        val pluginZip = zip(modules.mapKeys { (path, _) -> "kilo.jetbrains/$path" })
        val pluginFile = dir.resolve("kilo.jetbrains-7.2.1.zip")
        val cliFile = dir.resolve("kilo-cli.zip")
        Files.write(pluginFile, pluginZip)
        Files.write(cliFile, cli)
        val (target, platform) = ArtifactVerifier.hostTarget()
        val moduleHashes = modules.mapValues { sha(it.value) }
        val manifest = buildJsonObject {
            put("schemaVersion", 1)
            put("target", target)
            put("platform", platform)
            put("ideVersion", "2026.1")
            put(
                "plugin",
                buildJsonObject {
                    put("file", pluginFile.fileName.toString())
                    put("version", "7.2.1")
                    put("sha256", sha(pluginZip))
                    put("modules", buildJsonObject { moduleHashes.forEach { (path, hash) -> put(path, hash) } })
                },
            )
            put("cli", buildJsonObject {
                put("file", cliFile.fileName.toString())
                put("sha256", sha(cli))
            })
            put("driver", buildJsonObject {
                put("mainClass", "ai.kilocode.e2e.DriverMain")
                put("classpath", buildJsonArray {})
            })
            put("hashes", buildJsonObject {
                put("pluginZip", sha(pluginZip))
                put("cliDistribution", sha(cli))
                put("pluginModules", buildJsonObject { moduleHashes.forEach { (path, hash) -> put(path, hash) } })
                put("driverClasspath", buildJsonObject {})
            })
        }
        val manifestFile = dir.resolve("manifest.json")
        Files.writeString(manifestFile, manifest.toString())
        return Fixture(ArtifactVerifier.load(manifestFile), pluginFile, cliFile, modules)
    }

    @Test
    fun rejectsWrongTargetAndCorruptArtifacts(@TempDir dir: Path) {
        val fixture = fixture(dir)
        ArtifactVerifier.verifyHost(fixture.pkg)
        ArtifactVerifier.verifySupplied(fixture.pkg, fixture.plugin, fixture.cli)

        assertThrows(IllegalArgumentException::class.java) {
            ArtifactVerifier.verifyHost(fixture.pkg.copy(target = "plan9-arm64"))
        }
        Files.write(fixture.plugin, "corrupt".toByteArray())
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactVerifier.verifySupplied(fixture.pkg, fixture.plugin, fixture.cli)
        }
    }

    @Test
    fun rejectsUnsafeModulePaths(@TempDir dir: Path) {
        val fixture = fixture(dir)
        val manifest = Json.parseToJsonElement(Files.readString(fixture.pkg.manifestPath)).jsonObject
        for (bad in listOf("../escape.jar", "lib/../../escape.jar", "/tmp/escape.jar", "lib\\modules\\evil.jar")) {
            val badModules = buildJsonObject {
                for ((key, value) in manifest["hashes"]!!.jsonObject["pluginModules"]!!.jsonObject) put(key, value)
                put(bad, sha("x".toByteArray()))
            }
            val mutated = buildJsonObject {
                for ((key, value) in manifest) {
                    when (key) {
                        "plugin" -> put(
                            key,
                            buildJsonObject {
                                for ((innerKey, innerValue) in value.jsonObject) {
                                    if (innerKey == "modules") put(innerKey, badModules) else put(innerKey, innerValue)
                                }
                            },
                        )
                        "hashes" -> put(
                            key,
                            buildJsonObject {
                                for ((innerKey, innerValue) in value.jsonObject) {
                                    if (innerKey == "pluginModules") put(innerKey, badModules) else put(innerKey, innerValue)
                                }
                            },
                        )
                        else -> put(key, value)
                    }
                }
            }
            val file = dir.resolve("bad-manifest.json")
            Files.writeString(file, mutated.toString())
            assertThrows(IllegalArgumentException::class.java) { ArtifactVerifier.load(file) }
        }
    }

    @Test
    fun verifiesBothInstalledSplitModeSidesAndEmbeddedCli(@TempDir dir: Path) {
        val fixture = fixture(dir)
        val installed = dir.resolve("installed")
        if (Files.exists(installed)) installed.toFile().deleteRecursively()
        for ((relative, bytes) in fixture.modules) {
            val file = installed.resolve(relative)
            Files.createDirectories(file.parent)
            Files.write(file, bytes)
        }
        ArtifactVerifier.verifyInstalled(fixture.pkg, installed)

        Files.write(installed.resolve("lib/modules/kilo.jetbrains.frontend.jar"), "tampered".toByteArray())
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactVerifier.verifyInstalled(fixture.pkg, installed)
        }
    }
}
