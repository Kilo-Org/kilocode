package ai.kilocode.client.vfs

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorProvider
import com.intellij.openapi.fileEditor.ex.FileEditorManagerEx
import com.intellij.openapi.fileEditor.ex.FileEditorOpenMode
import com.intellij.openapi.fileEditor.ex.FileEditorOpenRequest
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Key
import com.intellij.util.concurrency.annotations.RequiresEdt

@Service(Service.Level.PROJECT)
class KiloVfsManager(private val project: Project) {
    @RequiresEdt
    fun open(
        kind: String,
        params: Map<String, String> = emptyMap(),
        focus: Boolean = true,
        selectAsCurrent: Boolean = true,
    ): Boolean {
        val file = file(kind, params) ?: return false
        file.putUserData(FOCUS, focus)
        if (ApplicationManager.getApplication().isUnitTestMode) {
            file.putUserData(FileEditorProvider.KEY, KiloFileEditorProvider())
        }
        val manager = FileEditorManager.getInstance(project)
        if (selectAsCurrent) {
            manager.openFile(file, focus)
        } else {
            val before = manager.selectedFiles.toList()
            val request = FileEditorOpenRequest()
                .withOpenMode(FileEditorOpenMode.DEFAULT)
                .withSelectAsCurrent(false)
                .withRequestFocus(false)
            FileEditorManagerEx.getInstanceEx(project).openFile(file, request)
            if (manager.selectedFiles.toList() != before && manager.selectedFiles.contains(file)) {
                val restore = before.firstOrNull() ?: manager.openFiles.firstOrNull { it != file }
                if (restore != null) manager.openFile(restore, false)
            }
        }
        return true
    }

    @RequiresEdt
    fun close(kind: String, params: Map<String, String> = emptyMap()) {
        val path = KiloPath(kind, params)
        val fs = KiloVirtualFileSystem.getInstance()
        val manager = FileEditorManager.getInstance(project)
        val file = fs.cached(path) ?: manager.openFiles
            .filterIsInstance<KiloVirtualFile>()
            .firstOrNull { it.path.canonical() == path.canonical() }
        if (file != null) manager.closeFile(file)
        fs.release(path)
    }

    @RequiresEdt
    fun updatePresentation(kind: String, params: Map<String, String> = emptyMap()) {
        val file = file(kind, params) ?: return
        FileEditorManager.getInstance(project).updateFilePresentation(file)
    }

    private fun file(kind: String, params: Map<String, String>): KiloVirtualFile? {
        val path = KiloPath(kind, params)
        val fs = KiloVirtualFileSystem.getInstance()
        return fs.refreshAndFindFileByPath(fs.getPath(path)) as? KiloVirtualFile
    }

    companion object {
        internal val FOCUS: Key<Boolean> = Key.create("ai.kilocode.vfs.focus")
    }
}
