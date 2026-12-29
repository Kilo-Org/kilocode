package ai.kilocode.e2e

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.contentOrNull
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

object ArtifactVerifier {
    data class Package(
        val manifestPath: Path,
        val target: String,
        val platform: String,
        val ideVersion: String,
        val plugin: Path,
        val pluginSha256: String,
        val cli: Path,
        val cliSha256: String,
        val modules: Map<String, String>,
    )

    private val json = Json { ignoreUnknownKeys = true }
    private const val FRONTEND = "lib/modules/kilo.jetbrains.frontend.jar"
    private const val BACKEND = "lib/modules/kilo.jetbrains.backend.jar"
    private val MODULE_PATH = Regex("^lib/(?:[A-Za-z0-9_+-][A-Za-z0-9._+-]*/)*[A-Za-z0-9_+][A-Za-z0-9._+-]*\\.jar$")
    private val SHA256 = Regex("^[0-9a-f]{64}$")

    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    fun hostTarget(): Pair<String, String> {
        val os = System.getProperty("os.name").lowercase()
        val name = when {
            os.contains("mac") || os.contains("darwin") -> "darwin"
            os.contains("linux") -> "linux"
            os.contains("windows") -> "windows"
            else -> error("Unsupported OS for e2e package: ${System.getProperty("os.name")}")
        }
        val arch = when (System.getProperty("os.arch").lowercase()) {
            "aarch64", "arm64" -> "arm64"
            "x86_64", "amd64" -> "x64"
            else -> error("Unsupported architecture for e2e package: ${System.getProperty("os.arch")}")
        }
        return "${name}-${arch}" to "${name}/${arch}"
    }

    private fun sha256File(path: Path): String {
        val digest = MessageDigest.getInstance("SHA-256")
        Files.newInputStream(path).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return hex(digest.digest())
    }

    private fun sha256Entry(zip: ZipFile, entry: ZipEntry): String {
        val digest = MessageDigest.getInstance("SHA-256")
        zip.getInputStream(entry).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return hex(digest.digest())
    }

    private fun fileIn(dir: Path, name: String): Path {
        require(name.isNotBlank() && !name.contains('/') && !name.contains('\\') && !name.contains("..")) {
            "Package manifest file name is invalid: $name"
        }
        return dir.resolve(name).normalize()
    }

    private fun moduleHashes(value: JsonObject, label: String): Map<String, String> {
        val hashes = value.mapValues { entry ->
            entry.value.jsonPrimitive.contentOrNull
                ?: error("Package manifest $label hash is missing for ${entry.key}")
        }
        for ((path, digest) in hashes) {
            val segments = path.split("/")
            require(
                MODULE_PATH.matches(path) &&
                    segments.none { it.isEmpty() || it == "." || it == ".." },
            ) { "Package manifest $label path is invalid: $path" }
            require(SHA256.matches(digest)) { "Package manifest $label hash is invalid for $path" }
        }
        return hashes
    }

    fun load(path: Path): Package {
        require(Files.isRegularFile(path)) { "Package manifest is missing: $path" }
        val root = json.parseToJsonElement(Files.readString(path)).jsonObject
        require(root["schemaVersion"]?.jsonPrimitive?.intOrNull == 1) {
            "Unsupported e2e package schemaVersion: ${root["schemaVersion"]?.jsonPrimitive?.contentOrNull}"
        }
        val target = root["target"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: error("Package manifest is missing target")
        val platform = root["platform"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: error("Package manifest is missing platform")
        val ideVersion = root["ideVersion"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: error("Package manifest is missing ideVersion")
        val plugin = root["plugin"]?.jsonObject ?: error("Package manifest is missing plugin")
        val cli = root["cli"]?.jsonObject ?: error("Package manifest is missing cli")
        val hashes = root["hashes"]?.jsonObject ?: error("Package manifest is missing hashes")
        val dir = path.toAbsolutePath().parent
        val pluginPath = fileIn(dir, plugin["file"]?.jsonPrimitive?.contentOrNull ?: error("Package manifest is missing plugin.file"))
        val cliPath = fileIn(dir, cli["file"]?.jsonPrimitive?.contentOrNull ?: error("Package manifest is missing cli.file"))
        val pluginSha = plugin["sha256"]?.jsonPrimitive?.contentOrNull ?: error("Package manifest is missing plugin.sha256")
        val cliSha = cli["sha256"]?.jsonPrimitive?.contentOrNull ?: error("Package manifest is missing cli.sha256")
        require(hashes["pluginZip"]?.jsonPrimitive?.contentOrNull == pluginSha) { "Package manifest plugin hashes disagree" }
        require(hashes["cliDistribution"]?.jsonPrimitive?.contentOrNull == cliSha) {
            "Package manifest CLI hashes disagree"
        }
        val modules = moduleHashes(
            plugin["modules"]?.jsonObject ?: error("Package manifest is missing plugin.modules"),
            "plugin.modules",
        )
        require(modules.containsKey(FRONTEND) && modules.containsKey(BACKEND)) {
            "Package manifest plugin modules are missing a split-mode side ($FRONTEND, $BACKEND)"
        }
        val declared = moduleHashes(
            hashes["pluginModules"]?.jsonObject ?: error("Package manifest is missing hashes.pluginModules"),
            "hashes.pluginModules",
        )
        require(declared == modules) { "Package manifest plugin module hashes disagree" }
        return Package(path, target, platform, ideVersion, pluginPath, pluginSha, cliPath, cliSha, modules)
    }

    fun verifyHost(pkg: Package) {
        val (target, platform) = hostTarget()
        require(pkg.target == target && pkg.platform == platform) {
            "Package target ${pkg.target} (${pkg.platform}) does not match host ${target} (${platform})"
        }
    }

    private fun verifyPluginZip(pkg: Package, plugin: Path) {
        ZipFile(plugin.toFile()).use { zip ->
            for ((relative, expected) in pkg.modules) {
                val entry = zip.getEntry("kilo.jetbrains/$relative")
                    ?: error("Plugin ZIP is missing split-mode module $relative")
                val actual = sha256Entry(zip, entry)
                require(actual == expected) {
                    "Plugin module $relative checksum mismatch: $actual (expected $expected)"
                }
            }
        }
    }

    fun verifySupplied(pkg: Package, plugin: Path, cli: Path) {
        require(Files.isRegularFile(plugin)) { "plugin archive is missing: $plugin" }
        require(Files.isRegularFile(cli)) { "local CLI archive is missing: $cli" }
        val pluginSha = sha256File(plugin)
        require(pluginSha == pkg.pluginSha256) {
            "Plugin ZIP checksum mismatch: $pluginSha (expected ${pkg.pluginSha256})"
        }
        val cliSha = sha256File(cli)
        require(cliSha == pkg.cliSha256) {
            "CLI archive checksum mismatch: $cliSha (expected ${pkg.cliSha256})"
        }
        verifyPluginZip(pkg, plugin)
    }

    private fun verifyEmbeddedCli(pkg: Package, pluginRoot: Path) {
        val backendJar = pluginRoot.resolve("lib/modules/kilo.jetbrains.backend.jar")
        require(Files.isRegularFile(backendJar)) { "Installed plugin is missing $BACKEND" }
        ZipFile(backendJar.toFile()).use { zip ->
            val entry = zip.getEntry("kilo-cli.zip")
                ?: error("Installed backend JAR is missing the embedded kilo-cli.zip")
            val actual = sha256Entry(zip, entry)
            require(actual == pkg.cliSha256) {
                "Embedded CLI archive does not match the supplied CLI distribution: $actual (expected ${pkg.cliSha256})"
            }
        }
    }

    fun verifyInstalled(pkg: Package, pluginRoot: Path) {
        require(Files.isDirectory(pluginRoot)) { "Installed plugin directory is missing: $pluginRoot" }
        val root = pluginRoot.toAbsolutePath().normalize()
        for ((relative, expected) in pkg.modules) {
            require(
                MODULE_PATH.matches(relative) &&
                    relative.split("/").none { it.isEmpty() || it == "." || it == ".." },
            ) { "Package manifest plugin module path is invalid: $relative" }
            val file = root.resolve(relative).normalize()
            require(file.startsWith(root)) { "Installed plugin path escapes the plugin root: $relative" }
            require(Files.isRegularFile(file)) { "Installed plugin is missing $relative" }
            val actual = sha256File(file)
            require(actual == expected) {
                "Installed plugin $relative does not match the supplied plugin ZIP: $actual (expected $expected)"
            }
        }
        verifyEmbeddedCli(pkg, pluginRoot)
    }
}
