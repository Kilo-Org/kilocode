package ai.kilocode.client.ui.md.hybrid

import ai.kilocode.client.session.ui.SessionSurface
import ai.kilocode.client.session.ui.selection.SessionCopyTarget
import ai.kilocode.client.session.ui.selection.SessionLinkTarget
import ai.kilocode.client.session.ui.selection.SessionSelection
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.ui.editor.EditorFolds
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.diagram.Fault
import ai.kilocode.client.ui.diagram.Out
import ai.kilocode.client.ui.diagram.ui.DiagramBlock
import ai.kilocode.client.ui.diagram.ui.DiagramPanel
import ai.kilocode.client.ui.diagram.ui.Diagrams
import ai.kilocode.client.ui.diagram.ui.diagramPalette
import ai.kilocode.client.ui.diagram.ui.diagramSpec
import ai.kilocode.client.ui.diagram.ui.openDiagramWindow
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.md.MAX_SEARCH_HIGHLIGHTS
import ai.kilocode.client.ui.md.MdCodeBlockBorder
import ai.kilocode.client.ui.md.MdCodeBlockFactory
import ai.kilocode.client.ui.md.MdCommon
import ai.kilocode.client.ui.md.MdSearchView
import ai.kilocode.client.ui.md.MdStyle
import ai.kilocode.client.ui.md.MdView
import ai.kilocode.log.KiloLog
import com.intellij.execution.ui.ConsoleViewContentType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.DataSink
import com.intellij.openapi.actionSystem.UiDataProvider
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.colors.EditorColors
import com.intellij.openapi.editor.ex.EditorEx
import com.intellij.openapi.editor.markup.HighlighterLayer
import com.intellij.openapi.editor.markup.HighlighterTargetArea
import com.intellij.openapi.fileTypes.FileType
import com.intellij.openapi.fileTypes.PlainTextFileType
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.util.registry.Registry
import com.intellij.openapi.util.text.StringUtil
import com.intellij.ui.components.JBTextArea
import com.intellij.ui.components.JBHtmlPane
import com.intellij.ui.components.JBHtmlPaneConfiguration
import com.intellij.ui.components.JBHtmlPaneStyleConfiguration
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBScrollPane
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.ExtendableHTMLViewFactory
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.UIUtil
import java.awt.BasicStroke
import java.awt.Color
import java.awt.Component
import java.awt.Cursor
import java.awt.Dimension
import java.awt.Font
import java.awt.Graphics
import java.awt.Graphics2D
import java.awt.Point
import java.awt.Rectangle
import java.awt.RenderingHints
import java.awt.Shape
import java.awt.event.HierarchyEvent
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import javax.swing.Box
import javax.swing.BoxLayout
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.JViewport
import javax.swing.ScrollPaneConstants
import javax.swing.SwingUtilities
import javax.swing.event.ChangeListener
import javax.swing.event.HyperlinkEvent
import javax.swing.text.AttributeSet
import javax.swing.text.Document
import javax.swing.text.Element
import javax.swing.text.Highlighter
import javax.swing.text.JTextComponent
import javax.swing.text.Position
import javax.swing.text.html.HTML
import javax.swing.text.html.HTMLDocument
import javax.swing.text.html.InlineView
import javax.swing.text.html.StyleSheet
import kotlin.reflect.KProperty
import javax.swing.text.View as SwingView

@Suppress("UnstableApiUsage")
internal open class MdViewHybrid(
    style: SessionEditorStyle = SessionEditorStyle.current(),
    private var selection: SessionSelection? = null,
    private val code: MdCodeBlockFactory = MdCodeBlockFactory.default(),
) : MdView {
    companion object {
        private val LOG = KiloLog.create(MdViewHybrid::class.java)
    }

    private val listeners = mutableListOf<MdView.LinkListener>()
    private val source = StringBuilder()
    private var style = style
    private var rendered = ""
    private var htmlCache: HtmlCache? = null
    private var disposed = false
    private val blocks = mutableListOf<View>()
    private var openFence: Fence? = null
    private var stale = false
    private val projector = MdProjector()
    private var searchRev = 0L
    private var nextSearchId = 1
    private val searchTags = HashMap<Int, MutableList<Any>>()
    private val searchListeners = mutableListOf<MdSearchView.SearchListener>()

    private val fontOverride = Override { opts().font }
    private val foregroundOverride = Override { opts().foreground }
    private val backgroundOverride = Override { opts().background }
    private val linkColorOverride = Override { opts().linkColor }
    private val codeBgOverride = Override { opts().codeBg }
    private val preBgOverride = Override { opts().preBg }
    private val preFgOverride = Override { opts().preFg }
    private val codeFontOverride = Override { opts().codeFont }
    private val quoteBorderOverride = Override { opts().quoteBorder }
    private val quoteFgOverride = Override { opts().quoteFg }
    private val tableBorderOverride = Override { opts().tableBorder }
    private var opaqueState = true

    private val root = RootPanel().apply {
        layout = BoxLayout(this, BoxLayout.Y_AXIS)
        isOpaque = true
        background = opts().background
    }

    override val component: JComponent get() = root

    override var font: Font by fontOverride

    override var foreground: Color by foregroundOverride

    override var background: Color by backgroundOverride

    override var linkColor: Color by linkColorOverride

    override var codeBg: Color by codeBgOverride

    override var preBg: Color by preBgOverride

    override var preFg: Color by preFgOverride

    override var codeFont: String by codeFontOverride

    override var quoteBorder: Color by quoteBorderOverride

    override var quoteFg: Color by quoteFgOverride

    override var tableBorder: Color by tableBorderOverride

    override var opaque: Boolean
        get() = opaqueState
        set(value) {
            if (disposed) return
            if (opaqueState == value) return
            opaqueState = value
            syncStyle()
        }

    override fun applyStyle(style: SessionEditorStyle) {
        if (disposed) return
        this.style = style
        // Selection colors are a session-wide concern applied once by SessionUi.applyStyle via the
        // shared SessionSelection. Re-applying them here would re-run setColorsScheme on every editor
        // registered across the whole transcript each time any single block is styled (a popup build,
        // an inline expand, a streaming delta), which triggers a full gutter reinit per editor and can
        // freeze the EDT. This view's own editors are styled by syncStyle() below.
        syncStyle()
    }

    override fun setSelection(selection: SessionSelection?) {
        if (disposed) return
        if (this.selection === selection) return
        this.selection = selection
        clearBlocks()
        syncBlocks()
    }

    override fun resetStyles() {
        if (disposed) return
        fontOverride.clear()
        foregroundOverride.clear()
        backgroundOverride.clear()
        linkColorOverride.clear()
        codeBgOverride.clear()
        preBgOverride.clear()
        preFgOverride.clear()
        codeFontOverride.clear()
        quoteBorderOverride.clear()
        quoteFgOverride.clear()
        tableBorderOverride.clear()
        opaqueState = true
        syncStyle()
    }

    override fun set(text: String) {
        if (disposed) return
        if (source.toString() == text) return
        source.clear()
        source.append(text)
        syncBlocks()
    }

    override fun append(delta: String) {
        if (disposed) return
        if (delta.isEmpty()) return
        val fence = openFence
        val view = blocks.lastOrNull()
        if (fence != null && view != null && clean(fence.char, delta)) {
            source.append(delta)
            view.grow(delta)
            stale = true
            root.revalidate()
            root.repaint()
            return
        }
        source.append(delta)
        syncBlocks()
    }

    override fun clear() {
        if (disposed) return
        if (source.isEmpty() && rendered.isEmpty() && root.componentCount == 0) return
        source.clear()
        rendered = ""
        htmlCache = null
        openFence = null
        stale = false
        clearBlocks()
        root.revalidate()
        root.repaint()
        searchChanged()
    }

    override fun addLinkListener(listener: MdView.LinkListener) {
        if (disposed) return
        listeners.add(listener)
    }

    override fun removeLinkListener(listener: MdView.LinkListener) {
        listeners.remove(listener)
    }

    override fun searchRevision(): Long = searchRev

    @Suppress("LoopWithTooManyJumpStatements")
    override fun searchBlocks(): List<MdSearchView.SearchBlock> {
        if (disposed) return emptyList()
        val out = ArrayList<MdSearchView.SearchBlock>()
        for (view in blocks) {
            val pane = view.searchPane() ?: continue
            val doc = pane.document
            val text = doc.getText(0, doc.length)
            if (text.isEmpty()) continue
            out.add(Block(view.searchId, pane, text, excluded(doc), searchRev))
        }
        return out
    }

    override fun clearSearchHighlights() {
        if (searchTags.isEmpty()) return
        for (view in blocks) {
            val pane = view.searchPane() ?: continue
            clearTags(view.searchId, pane)
        }
        searchTags.clear()
    }

    private inner class Block(
        override val id: Int,
        override val component: JComponent,
        override val text: String,
        override val excluded: List<TextRange>,
        override val revision: Long,
    ) : MdSearchView.SearchBlock {
        private val pane = component as? JTextComponent

        override fun applyHighlights(ranges: List<TextRange>, current: TextRange?) {
            if (disposed) return
            val pane = pane ?: return
            clearTags(id, pane)
            val normal = painter(false)
            val active = painter(true)
            for (range in ranges.take(MAX_SEARCH_HIGHLIGHTS)) addTag(id, pane, range, normal)
            current?.let { addTag(id, pane, it, active) }
            pane.repaint()
        }

        override fun clearHighlights() {
            pane?.let { clearTags(id, it) }
        }

        @Suppress("ReturnCount", "MaxLineLength")
        override fun rect(range: TextRange): Rectangle? {
            if (disposed) return null
            val pane = pane ?: return null
            if (!pane.isShowing) return null
            val bounds = paneRect(pane, range) ?: return null
            val point = runCatching { SwingUtilities.convertPoint(pane, bounds.x, bounds.y, root) }.getOrNull()
                ?: return null
            return Rectangle(point.x, point.y, bounds.width, bounds.height)
        }

        override fun scrollIntoView(range: TextRange) {
            if (disposed) return
            val pane = pane ?: return
            paneRect(pane, range)?.let { pane.scrollRectToVisible(it) }
        }
    }

    private fun paneRect(pane: JTextComponent, range: TextRange): Rectangle? {
        val start = runCatching { pane.modelToView2D(range.startOffset)?.bounds }.getOrNull() ?: return null
        val end = runCatching {
            pane.modelToView2D((range.endOffset - 1).coerceAtLeast(range.startOffset))?.bounds
        }.getOrNull() ?: start
        return start.union(end)
    }

    override fun addSearchListener(listener: MdSearchView.SearchListener) {
        if (searchListeners.contains(listener)) return
        searchListeners.add(listener)
    }

    override fun removeSearchListener(listener: MdSearchView.SearchListener) {
        searchListeners.remove(listener)
    }

    private fun addTag(id: Int, pane: JTextComponent, range: TextRange, painter: Highlighter.HighlightPainter) {
        val doc = pane.document
        val start = range.startOffset.coerceIn(0, doc.length)
        val end = range.endOffset.coerceIn(start, doc.length)
        if (end <= start) return
        val tag = runCatching { pane.highlighter.addHighlight(start, end, painter) }.getOrNull() ?: return
        searchTags.getOrPut(id) { mutableListOf() }.add(tag)
    }

    private fun clearTags(id: Int, pane: JTextComponent) {
        val tags = searchTags.remove(id) ?: return
        for (tag in tags) runCatching { pane.highlighter.removeHighlight(tag) }
    }

    private fun excluded(doc: Document): List<TextRange> {
        val out = ArrayList<TextRange>()
        collectPre(doc.defaultRootElement, out)
        return out
    }

    private fun collectPre(element: Element?, out: MutableList<TextRange>) {
        if (element == null) return
        if (element.name.equals("pre", ignoreCase = true)) {
            out.add(TextRange(element.startOffset, element.endOffset))
            return
        }
        for (i in 0 until element.elementCount) collectPre(element.getElement(i), out)
    }

    private fun painter(current: Boolean): Highlighter.HighlightPainter {
        val attrs = style.editorScheme.getAttributes(EditorColors.TEXT_SEARCH_RESULT_ATTRIBUTES)
        val fill = attrs?.backgroundColor
            ?: style.editorScheme.getColor(EditorColors.SELECTION_BACKGROUND_COLOR)
            ?: UiStyle.Colors.editorBackground()
        val caret = style.editorScheme.getColor(EditorColors.CARET_COLOR) ?: UIUtil.getLabelForeground()
        return SearchPainter(fill, current, caret)
    }

    private fun searchChanged() {
        if (disposed) return
        searchRev++
        for (listener in searchListeners.toList()) listener.onSearchChanged()
    }

    @Suppress("MagicNumber")
    private inner class SearchPainter(
        private val fill: Color,
        private val current: Boolean,
        private val outline: Color,
    ) : Highlighter.HighlightPainter {
        override fun paint(g: Graphics, p0: Int, p1: Int, bounds: Shape, c: JTextComponent) {
            // HTML text views can report line-wide highlight bounds. Draw the actual glyph range so
            // the rounded background wraps only the matched words.
            val rect = rangeRect(c, p0, p1) ?: (bounds as? Rectangle) ?: bounds.bounds
            if (rect.width <= 0 || rect.height <= 0) return
            val g2 = g.create() as Graphics2D
            try {
                g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
                val arc = JBUI.scale(3)
                g2.color = fill
                g2.fillRoundRect(rect.x, rect.y, rect.width, rect.height, arc, arc)
                if (current) {
                    g2.color = outline
                    g2.stroke = BasicStroke(JBUI.scale(1).toFloat().coerceAtLeast(1f))
                    val pad = JBUI.scale(1)
                    g2.drawRoundRect(
                        rect.x + pad,
                        rect.y + pad,
                        (rect.width - pad * 2).coerceAtLeast(1),
                        (rect.height - pad * 2).coerceAtLeast(1),
                        arc,
                        arc,
                    )
                }
            } finally {
                g2.dispose()
            }
        }
    }

    private fun rangeRect(c: JTextComponent, p0: Int, p1: Int): Rectangle? {
        val start = runCatching { c.modelToView2D(p0)?.bounds }.getOrNull() ?: return null
        val end = runCatching { c.modelToView2D((p1 - 1).coerceAtLeast(p0))?.bounds }.getOrNull() ?: start
        return start.union(end)
    }

    override fun markdown(): String = source.toString()

    override fun markdown(limit: Int): String = source.substring(0, limit.coerceIn(0, source.length))

    override fun html(): String {
        if (stale) {
            val out = projector.project(source.toString())
            rendered = out.html
            openFence = out.open
            stale = false
        }
        return process(rendered, opts())
    }

    override fun overrideSheet(): String = MdCommon.rules(opts())

    override fun simulateLink(href: String) {
        if (disposed) return
        dispatch(MdView.LinkEvent(href))
    }

    override fun dispose() {
        disposed = true
        listeners.clear()
        searchListeners.clear()
        searchTags.clear()
        source.clear()
        rendered = ""
        htmlCache = null
        openFence = null
        stale = false
        clearBlocks()
    }

    private fun syncStyle() {
        if (disposed) return
        val opts = opts()
        root.isOpaque = opts.opaque
        if (opts.opaque) root.background = opts.background
        for (view in blocks) view.style(opts)
        root.revalidate()
        root.repaint()
        searchChanged()
    }

    private fun syncBlocks() {
        if (disposed) return
        val text = source.toString()
        val out = projector.project(text)
        rendered = out.html
        openFence = out.open
        stale = false
        val next = out.blocks
        if (text.isEmpty()) {
            openFence = null
            clearBlocks()
            root.revalidate()
            root.repaint()
            searchChanged()
            return
        }
        sync(next)
        root.revalidate()
        root.repaint()
        searchChanged()
    }

    private fun clearBlocks() {
        blocks.forEach {
            it.searchPane()?.let { pane -> clearTags(it.searchId, pane) }
            Disposer.dispose(it.disposable)
        }
        blocks.clear()
        root.removeAll()
    }

    private fun sync(next: List<Desc>) {
        var at = 0
        while (at < blocks.size && at < next.size) {
            val view = blocks[at]
            val desc = next[at]
            if (!view.compatible(desc)) break
            view.update(desc)
            at++
        }
        removeBlocks(at)
        for (desc in next.drop(at)) addBlock(view(desc))
    }

    private fun clean(char: Char, delta: String): Boolean {
        if (delta.contains(char)) return false
        val start = source.lastIndexOf("\n") + 1
        for (idx in start until source.length) {
            if (source[idx] == char) return false
        }
        return true
    }

    private fun removeBlocks(start: Int) {
        if (start >= blocks.size) return
        val idx = if (start == 0) 0 else start * 2 - 1
        while (root.componentCount > idx) root.remove(root.componentCount - 1)
        val stale = blocks.drop(start)
        repeat(blocks.size - start) { blocks.removeAt(blocks.lastIndex) }
        stale.forEach {
            it.searchPane()?.let { pane -> clearTags(it.searchId, pane) }
            Disposer.dispose(it.disposable)
        }
    }

    private fun addGap() {
        if (root.componentCount == 0) return
        root.add(Box.createVerticalStrut(JBUI.scale(SessionUiStyle.View.Code.BLOCK_GAP)))
    }

    private fun addBlock(view: View) {
        addGap()
        view.component.alignmentX = JComponent.LEFT_ALIGNMENT
        blocks.add(view)
        root.add(view.component)
    }

    private fun view(desc: Desc): View {
        val disposable = Disposer.newDisposable("Markdown block")
        return when (desc) {
            is Desc.Html -> HtmlView(desc, htmlBlock(desc.body, disposable), disposable)
            is Desc.Table -> TableView(desc, tableBlock(desc.body, disposable), disposable)
            is Desc.Code -> when (val kind = desc.kind) {
                is Kind.Source -> CodeView(desc, codeBlock(desc.text, kind, disposable), disposable)
                is Kind.Terminal -> TermView(desc, terminalBlock(desc.text, kind, disposable), disposable)
                is Kind.Diagram -> DiagramView(desc, kind, disposable)
            }
        }
    }

    // The platform's word-break view returns a null-backed Segment that breaks Swing bidi navigation.
    // Preserve its near-zero geometry while inheriting InlineView's document-backed text.
    private class Wrap @RequiresEdt constructor(element: Element) : InlineView(element) {
        companion object {
            private const val SPAN = 0.01f
        }

        override fun paint(g: Graphics?, allocation: Shape?) = Unit

        override fun getMinimumSpan(axis: Int): Float = 0f

        override fun getMaximumSpan(axis: Int): Float = if (axis == X_AXIS) 0f else Int.MAX_VALUE.toFloat()

        override fun getPreferredSpan(axis: Int): Float = if (axis == X_AXIS) SPAN else 0f

        @RequiresEdt
        override fun setSize(width: Float, height: Float) = super.setSize(0f, 0f)

        override fun breakView(axis: Int, offset: Int, pos: Float, len: Float): SwingView = this

        override fun getBreakWeight(axis: Int, pos: Float, len: Float): Int = ExcellentBreakWeight
    }

    private fun htmlBlock(body: String, disposable: Disposable): JBHtmlPane {
        val opts = opts()
        return object : JBHtmlPane(
            JBHtmlPaneStyleConfiguration {
                enableInlineCodeBackground = false
                enableCodeBlocksBackground = false
            },
            JBHtmlPaneConfiguration {
                customStyleSheetProvider { sheet() }
                extensions(object : ExtendableHTMLViewFactory.Extension {
                    override fun invoke(element: Element, view: SwingView): SwingView? =
                        if (element.name.equals("wbr", ignoreCase = true)) Wrap(element) else null
                })
            },
        ), UiDataProvider, SessionLinkTarget {
            // A stationary pointer over scrolling content must keep this pane's hovered link and
            // cursor fresh, so we replay a synthetic mouse move whenever the enclosing viewport
            // scrolls. Only the pane under the pointer subscribes — otherwise every prose block in a
            // large transcript would run a native pointer query + event dispatch on every scroll tick.
            private var viewport: JViewport? = null
            private var listening = false
            private var popup = false
            private val scroll = ChangeListener { hover() }
            private val pointer = object : java.awt.event.MouseAdapter() {
                override fun mouseEntered(e: MouseEvent) = listen(true)
                override fun mouseExited(e: MouseEvent) = listen(false)
            }
            private val hierarchy = java.awt.event.HierarchyListener { event ->
                if (event.changeFlags and HierarchyEvent.PARENT_CHANGED.toLong() != 0L) retarget()
            }

            init {
                addMouseListener(pointer)
                addHierarchyListener(hierarchy)
                Disposer.register(disposable) {
                    listen(false)
                    removeMouseListener(pointer)
                    removeHierarchyListener(hierarchy)
                }
            }

            override fun addNotify() {
                super.addNotify()
                retarget()
            }

            override fun removeNotify() {
                listen(false)
                viewport = null
                super.removeNotify()
            }

            override fun uiDataSnapshot(sink: DataSink) {
                selection?.provideCopy(sink) { document.getText(0, document.length).trim() }
            }

            @RequiresEdt
            override fun linkAt(point: Point): String? = resolveLink(point)

            @RequiresEdt
            override fun popupTriggered() {
                popup = true
            }

            @RequiresEdt
            override fun processMouseEvent(event: MouseEvent) {
                // Swing's link controller sees MOUSE_CLICKED, but the popup flag can be set
                // only on the preceding press or release (for example, a macOS Control-click).
                when (event.id) {
                    MouseEvent.MOUSE_PRESSED -> popup = event.isPopupTrigger
                    MouseEvent.MOUSE_RELEASED -> popup = popup || event.isPopupTrigger
                    MouseEvent.MOUSE_CLICKED -> {
                        val activate = !popup && !event.isConsumed && UIUtil.isActionClick(event, MouseEvent.MOUSE_CLICKED, true)
                        popup = false
                        if (!activate) return
                    }
                }
                super.processMouseEvent(event)
            }

            // Follow the enclosing viewport as this pane is reparented, keeping any live subscription.
            private fun retarget() {
                val next = SwingUtilities.getAncestorOfClass(JViewport::class.java, this) as? JViewport
                if (viewport === next) return
                if (listening) viewport?.removeChangeListener(scroll)
                viewport = next
                if (listening) viewport?.addChangeListener(scroll)
            }

            // Track viewport scrolls only while the pointer is over this pane.
            private fun listen(on: Boolean) {
                if (listening == on) return
                listening = on
                if (on) viewport?.addChangeListener(scroll) else viewport?.removeChangeListener(scroll)
            }

            private fun hover() {
                val pt = runCatching { mousePosition }.getOrNull()
                val event = if (pt == null) {
                    MouseEvent(this, MouseEvent.MOUSE_EXITED, System.currentTimeMillis(), 0, -1, -1, 0, false, MouseEvent.NOBUTTON)
                } else {
                    MouseEvent(this, MouseEvent.MOUSE_MOVED, System.currentTimeMillis(), 0, pt.x, pt.y, 0, false, MouseEvent.NOBUTTON)
                }
                dispatchEvent(event)
            }
        }.apply {
            isEditable = false
            isOpaque = opts.opaque
            background = opts.background
            text = html(body, opts)
            selection?.register(this, disposable)
            addHyperlinkListener { e ->
                if (e.eventType != HyperlinkEvent.EventType.ACTIVATED) return@addHyperlinkListener
                val href = e.description ?: return@addHyperlinkListener
                val pt = linkPoint(e) ?: (e.inputEvent as? java.awt.event.MouseEvent)?.point
                dispatch(MdView.LinkEvent(href, pt, this))
            }
        }
    }

    private fun JBHtmlPane.linkPoint(event: HyperlinkEvent): Point? {
        val elem = event.sourceElement ?: return null
        return runCatching {
            val start = modelToView2D(elem.startOffset)?.bounds ?: return@runCatching null
            val end = modelToView2D((elem.endOffset - 1).coerceAtLeast(elem.startOffset))?.bounds ?: start
            val bounds = start.union(end)
            Point(bounds.x + bounds.width / 2, bounds.y)
        }.getOrNull()
    }

    @RequiresEdt
    private fun JBHtmlPane.resolveLink(point: Point): String? {
        if (!contains(point)) return null
        val doc = document as? HTMLDocument ?: return null
        val text = ui ?: return null
        val bias = arrayOfNulls<Position.Bias>(1)
        val pos = text.viewToModel2D(this, point, bias)
        val offset = if (bias.first() == Position.Bias.Backward) pos - 1 else pos
        val adjacent = if (offset == pos) pos - 1 else pos
        // Swing maps even whitespace to the nearest caret. Test the glyph on either side of that
        // caret, using both biases so a character at a wrap boundary stays on its own visual line.
        for (index in intArrayOf(offset, adjacent)) {
            if (index !in 0 until doc.length) continue
            val anchor = doc.getCharacterElement(index).attributes.getAttribute(HTML.Tag.A) as? AttributeSet ?: continue
            val href = anchor.getAttribute(HTML.Attribute.HREF) as? String ?: continue
            if (href.isBlank()) continue
            val start = text.modelToView2D(this, index, Position.Bias.Forward) ?: continue
            val end = text.modelToView2D(this, index + 1, Position.Bias.Backward) ?: continue
            if (point.x >= minOf(start.x, end.x) && point.x < maxOf(start.x, end.x) &&
                point.y >= start.minY && point.y < start.maxY
            ) return href
        }
        return null
    }

    private fun tableBlock(body: String, disposable: Disposable): JBScrollPane {
        val opts = opts()
        val inner = htmlBlock(body, disposable)
        val pane = object : JBScrollPane(inner), SessionCopyTarget {
            override val copyAnchor: JComponent get() = this

            override fun copyText() = inner.document.getText(0, inner.document.length).trim()

            // Width is pinned to 0 so BoxLayout shrinks the pane to the container while the wide
            // table scrolls horizontally inside it. Height is derived from the inner pane's current
            // preferred height on every pass so it is correct once the html view is realized
            // (a static measurement taken before layout is too small and crops the table).
            override fun getPreferredSize() = Dimension(0, tableHeight(this, inner))

            override fun getMinimumSize() = Dimension(0, tableHeight(this, inner))

            override fun getMaximumSize() = Dimension(Int.MAX_VALUE, tableHeight(this, inner))
        }
        styleTablePane(pane, opts)
        return pane
    }

    private fun codeBlock(text: String, kind: Kind.Source, disposable: Disposable): JBScrollPane {
        val opts = opts()
        val value = sourceText(text, kind)
        val field = runCatching {
            codeField(kind.file, opts, value, false, disposable)
        }.getOrElse { err ->
            LOG.warn("kind=markdown codeEditor=true failed message=${err.message}", err)
            if (code.opts.editorOnly) runCatching {
                codeField(PlainTextFileType.INSTANCE, opts, value, false, disposable)
            }.getOrElse { fallback ->
                LOG.warn("kind=markdown codeEditor=true fallback=plain failed message=${fallback.message}", fallback)
                throw fallback
            } else {
                textArea(value, opts, disposable)
            }
        }
        val label = code.opts.fold?.invoke(value)
        if (label == null || field !is CodeField) {
            sizeCodeField(field, value)
            val pane = object : CodePane(field), SessionCopyTarget {
                override val copyAnchor: JComponent get() = this

                override fun copyText() = fieldText(field)
            }
            styleCodePane(pane, opts)
            sizeCodePane(pane, field)
            return pane
        }
        // A foldable block leaves its field unpinned so the editor's own preferred height tracks
        // the fold, and the pane measures itself from that on every pass.
        val pane = object : FoldPane(field), SessionCopyTarget {
            override val copyAnchor: JComponent get() = this

            override fun copyText() = fieldText(field)
        }
        styleCodePane(pane, opts)
        // A fold changes the block's height and what it draws, so re-measure and repaint the whole
        // markdown root, the same way every other block size change in this view does.
        field.fold(label) {
            root.revalidate()
            root.repaint()
        }
        return pane
    }

    private fun sourceText(text: String, kind: Kind.Source): String {
        val value = StringUtil.convertLineSeparators(text).trimEnd('\n')
        if (kind.highlight == Highlight.DiffPure) return MdDiffHighlight.display(value).text
        return value
    }

    private fun terminalBlock(text: String, kind: Kind.Terminal, disposable: Disposable): JBScrollPane {
        val opts = opts()
        val term = MdTerminal.decode(text, kind.stream)
        val value = shellDisplay(term, kind.mode)
        val field = codeField(PlainTextFileType.INSTANCE, opts, value.text, false, disposable)
        sizeCodeField(field, value.text)
        val pane = object : CodePane(field), SessionCopyTarget {
            override val copyAnchor: JComponent get() = this

            override fun copyText() = field.text
        }
        styleCodePane(pane, opts)
        sizeCodePane(pane, field)
        applyTerm(field, term, kind.mode, value)
        return pane
    }

    private fun palette(opts: MdStyle) = diagramPalette(style, opts)

    private fun spec() = diagramSpec(style)

    private fun styleCodePane(pane: JBScrollPane, opts: MdStyle) {
        pane.apply {
            val width = SessionUiStyle.View.Code.BORDER_WIDTH
            border = when (code.opts.border) {
                MdCodeBlockBorder.All -> JBUI.Borders.customLine(opts.codeBorder, width)
                MdCodeBlockBorder.Horizontal -> JBUI.Borders.customLine(opts.codeBorder, width, 0, width, 0)
                MdCodeBlockBorder.Bottom -> JBUI.Borders.customLine(opts.codeBorder, 0, 0, width, 0)
                MdCodeBlockBorder.None -> JBUI.Borders.empty()
            }
            viewportBorder = JBUI.Borders.empty(
                SessionUiStyle.View.Code.topPadding(),
                code.opts.horizontalPadding,
                SessionUiStyle.View.Code.VIEWPORT_BOTTOM_PADDING,
                code.opts.horizontalPadding,
            )
            // CodePane paints its own (optionally rounded) fill, so the pane stays non-opaque; the
            // viewport still fills the inner rectangle with the surface color.
            background = opts.preBg
            viewport.isOpaque = true
            viewport.background = opts.preBg
            horizontalScrollBarPolicy = ScrollPaneConstants.HORIZONTAL_SCROLLBAR_AS_NEEDED
            verticalScrollBarPolicy = code.opts.verticalPolicy
            isWheelScrollingEnabled = true
            setOverlappingScrollBar(code.opts.overlapScrollbar)
            horizontalScrollBar.preferredSize = Dimension(0, JBUI.scale(SessionUiStyle.View.Code.SCROLLBAR_HEIGHT))
            horizontalScrollBar.isOpaque = true
            if (code.opts.verticalPolicy == ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER) {
                verticalScrollBar.preferredSize = JBUI.emptySize()
            }
        }
    }

    private fun codeField(file: FileType, opts: MdStyle, text: String, soft: Boolean, disposable: Disposable) =
        CodeField(file, opts, text, soft).also { ed ->
            Disposer.register(disposable) {
                ed.getEditor(false)?.let(EditorFactory.getInstance()::releaseEditor)
            }
            ed.setDisposedWith(disposable)
            selection?.register(ed, disposable)
        }

    private fun applyEditorChrome(ed: EditorEx, opts: MdStyle, soft: Boolean) {
        style.applyToEditor(ed)
        ed.setBorder(JBUI.Borders.empty())
        ed.scrollPane.border = JBUI.Borders.empty()
        ed.scrollPane.viewportBorder = JBUI.Borders.empty()
        ed.backgroundColor = opts.preBg
        ed.scrollPane.background = opts.preBg
        ed.scrollPane.isOpaque = true
        ed.scrollPane.viewport.isOpaque = true
        ed.scrollPane.viewport.background = opts.preBg
        ed.settings.isUseSoftWraps = soft
        ed.settings.isAdditionalPageAtBottom = false
        ed.scrollPane.horizontalScrollBarPolicy = ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER
        ed.scrollPane.verticalScrollBarPolicy = ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER
    }

    private fun fieldText(component: Component): String = when (component) {
        is CodeField -> component.text
        is JBTextArea -> component.text
        else -> ""
    }

    private fun sizeCodeField(component: JComponent, text: String) {
        val height = codeHeight(component, text, null)
        val width = codeWidth(component, text)
        component.preferredSize = Dimension(width, height)
        component.minimumSize = Dimension(0, height)
        component.maximumSize = Dimension(Int.MAX_VALUE, height)
    }

    private fun sizeCodePane(pane: JBScrollPane, component: JComponent) {
        val pad = pane.viewportBorder.getBorderInsets(pane)
        val text = fieldText(component)
        val content = codeHeight(component, text, code.opts.maxLines)
        // An overlapping scrollbar floats over the content, so it reserves no bottom band; only add
        // the scrollbar height when it takes its own row beneath the content.
        val scrollbar = if (code.opts.overlapScrollbar) 0 else pane.horizontalScrollBar.preferredSize.height
        val height = content + pane.insets.top + pane.insets.bottom + pad.top + pad.bottom + scrollbar
        pane.preferredSize = Dimension(0, height)
        pane.minimumSize = Dimension(0, height)
        pane.maximumSize = Dimension(Int.MAX_VALUE, height)
    }

    private fun styleTablePane(pane: JBScrollPane, opts: MdStyle) {
        pane.apply {
            border = JBUI.Borders.empty()
            viewportBorder = JBUI.Borders.empty()
            isOpaque = opts.opaque
            background = opts.background
            viewport.isOpaque = opts.opaque
            viewport.background = opts.background
            horizontalScrollBarPolicy = ScrollPaneConstants.HORIZONTAL_SCROLLBAR_AS_NEEDED
            verticalScrollBarPolicy = ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER
            isWheelScrollingEnabled = true
            setOverlappingScrollBar(false)
            horizontalScrollBar.preferredSize = Dimension(0, JBUI.scale(SessionUiStyle.View.Code.SCROLLBAR_HEIGHT))
            horizontalScrollBar.isOpaque = opts.opaque
            verticalScrollBar.preferredSize = JBUI.emptySize()
        }
    }

    private fun tableHeight(pane: JBScrollPane, inner: JComponent): Int {
        val pad = pane.viewportBorder?.getBorderInsets(pane) ?: JBUI.emptyInsets()
        return inner.preferredSize.height + pane.insets.top + pane.insets.bottom +
            pad.top + pad.bottom + pane.horizontalScrollBar.preferredSize.height
    }

    private fun codeWidth(component: JComponent, text: String): Int {
        val metrics = component.getFontMetrics(component.font)
        val width = text.lineSequence().maxOfOrNull { metrics.stringWidth(it) } ?: 0
        return width + JBUI.scale(SessionUiStyle.View.Code.WIDTH_PADDING)
    }

    private fun codeHeight(component: JComponent, text: String, max: Int?): Int {
        val count = text.lineSequence().count()
        val base = count.coerceAtLeast(SessionUiStyle.View.Code.MIN_ROWS)
        val rows = max?.let { base.coerceAtMost(it) } ?: base
        val field = component as? CodeField
        if (field != null) {
            field.ensureWillComputePreferredSize()
            val ed = field.getEditor(false)
            val line = ed?.lineHeight ?: component.getFontMetrics(component.font).height
            if (max != null) return line * rows
            return maxOf(field.preferredSize.height, line * rows)
        }
        val line = component.getFontMetrics(component.font).height
        return line * rows
    }

    private fun textArea(text: String, opts: MdStyle, disposable: Disposable) = object : JBTextArea(text.trimEnd('\n')), SessionCopyTarget {
        override val copyAnchor: JComponent get() = this

        override fun copyText() = this.text
    }.apply {
        isEditable = false
        lineWrap = false
        styleTextArea(this, opts)
        border = JBUI.Borders.empty(
            SessionUiStyle.View.Code.VIEWPORT_TOP_PADDING,
            SessionUiStyle.View.Code.VIEWPORT_HORIZONTAL_PADDING,
        )
        selection?.register(this, disposable)
    }

    private fun styleTextArea(area: JBTextArea, opts: MdStyle) {
        area.isOpaque = true
        area.background = opts.preBg
        area.foreground = opts.preFg
        area.font = style.editorFont
    }

    private inner class CodeField(file: FileType, opts: MdStyle, value: String, val soft: Boolean) :
        com.intellij.ui.EditorTextField(
            EditorFactory.getInstance().createDocument(value.trimEnd('\n')),
            ProjectManager.getInstance().defaultProject,
            file,
            true,
            false,
        ), SessionCopyTarget {
        override val copyAnchor: JComponent get() = this

        override fun copyText() = text

        init {
            setFontInheritedFromLAF(false)
            font = style.editorFont
            addSettingsProvider { ed -> applyEditorChrome(ed, opts, soft) }
        }

        override fun uiDataSnapshot(sink: DataSink) {
            super.uiDataSnapshot(sink)
            selection?.provideCopy(sink) { text }
        }

        /**
         * Renders the whole block folded behind [label], reusing the prompt input's fold controller
         * so the transcript gives the same interaction: click the placeholder to unfold, fold back
         * from the gutter handle, and no gutter at all once nothing is folded.
         */
        fun fold(label: String, resize: () -> Unit) {
            val folds = EditorFolds(live = { getEditor(false) }, resize = resize)
            addSettingsProvider { ed ->
                folds.install(ed)
                if (ed.foldingModel.allFoldRegions.isEmpty()) folds.fold(ed, 0, ed.document.textLength, label)
            }
        }
    }

    /**
     * A code pane whose height follows the editor's folded state instead of the document's line
     * count, so a folded block occupies one line and an unfolded one grows back to the cap.
     */
    private open inner class FoldPane(private val field: CodeField) : CodePane(field) {
        override fun getPreferredSize() = Dimension(0, foldHeight(this, field))

        override fun getMinimumSize() = Dimension(0, foldHeight(this, field))

        override fun getMaximumSize() = Dimension(Int.MAX_VALUE, foldHeight(this, field))
    }

    private fun foldHeight(pane: JBScrollPane, field: CodeField): Int {
        val pad = pane.viewportBorder?.getBorderInsets(pane) ?: JBUI.emptyInsets()
        val ed = field.getEditor(false)
        val line = ed?.lineHeight ?: field.getFontMetrics(field.font).height
        // Visual lines collapse to one while folded, which document line count cannot express.
        val rows = ed?.let { it.offsetToVisualLine(it.document.textLength, true) + 1 }
            ?: field.text.lineSequence().count()
        val capped = code.opts.maxLines?.let { rows.coerceAtMost(it) } ?: rows
        val scrollbar = if (code.opts.overlapScrollbar) 0 else pane.horizontalScrollBar.preferredSize.height
        return line * capped.coerceAtLeast(SessionUiStyle.View.Code.MIN_ROWS) +
            pane.insets.top + pane.insets.bottom + pad.top + pad.bottom + scrollbar
    }

    private inner class RootPanel : JPanel(), UiDataProvider {
        override fun uiDataSnapshot(sink: DataSink) {
            selection?.provideCopy(sink) { markdown() }
        }
    }

    private open inner class CodePane(component: JComponent) : JBScrollPane(component) {
        // Non-opaque so the surface can round its corners over the backdrop; the fill is painted
        // below. Bodies that draw their own edge separators (a non-None border, e.g. tool diffs)
        // keep square corners.
        override fun isOpaque(): Boolean = false

        override fun paintComponent(g: Graphics) {
            val g2 = g.create() as Graphics2D
            try {
                g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
                g2.color = background
                val arc = if (code.opts.border == MdCodeBlockBorder.None) JBUI.scale(SessionUiStyle.View.BLOCK_ARC) else 0
                if (arc > 0) g2.fillRoundRect(0, 0, width, height, arc, arc) else g2.fillRect(0, 0, width, height)
            } finally {
                g2.dispose()
            }
            super.paintComponent(g)
        }

        override fun paintChildren(g: Graphics) {
            if (code.opts.border != MdCodeBlockBorder.None) return super.paintChildren(g)
            SessionSurface.clipped(g, width, height) { super.paintChildren(it) }
        }

        override fun doLayout() {
            super.doLayout()
            if (code.opts.verticalPolicy != ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER) return
            val view = viewport.view ?: return
            val size = viewport.extentSize
            if (size.height <= 0 || view.height == size.height) return
            view.setSize(view.width.coerceAtLeast(size.width), size.height)
        }
    }

    private inner class Override<T>(private val base: () -> T) {
        var value: T? = null
            private set

        operator fun getValue(ref: Any?, property: KProperty<*>): T = value ?: base()

        operator fun setValue(ref: Any?, property: KProperty<*>, next: T) {
            if (disposed) return
            if (value == next) return
            value = next
            syncStyle()
        }

        fun clear() {
            value = null
        }
    }

    private fun shellDisplay(term: Term, mode: Mode): ShellDisplay {
        if (mode == Mode.Shell) return MdShellHighlight.project(term.text)
        if (mode == Mode.Command) return MdShellHighlight.command(term.text)
        return ShellDisplay(term.text, emptyList())
    }

    private fun applyTerm(field: CodeField, term: Term, mode: Mode, display: ShellDisplay = shellDisplay(term, mode)) {
        val editor = field.getEditor(true) ?: return
        editor.markupModel.removeAllHighlighters()
        if (mode == Mode.Shell || mode == Mode.Command) {
            applyShell(field, display)
            return
        }
        val size = editor.document.textLength
        for (range in term.ranges) {
            val start = range.start.coerceAtMost(size)
            val end = range.end.coerceAtMost(size)
            if (start >= end) continue
            val type = ConsoleViewContentType.getConsoleViewType(range.key)
            val key = type.attributesKey
            if (key != null) {
                editor.markupModel.addRangeHighlighter(
                    key,
                    start,
                    end,
                    HighlighterLayer.SYNTAX + 1,
                    HighlighterTargetArea.EXACT_RANGE,
                )
            } else {
                editor.markupModel.addRangeHighlighter(
                    start,
                    end,
                    HighlighterLayer.SYNTAX + 1,
                    type.attributes,
                    HighlighterTargetArea.EXACT_RANGE,
                )
            }
        }
    }

    private fun applyShell(field: CodeField, display: ShellDisplay) {
        val editor = field.getEditor(false) ?: return
        MdShellHighlight.apply(editor, display)
    }

    private fun dispatch(event: MdView.LinkEvent) {
        for (l in listeners) l.onLink(event)
    }

    private fun sheet(): StyleSheet {
        val sheet = StyleSheet()
        val rules = overrideSheet()
        if (rules.isEmpty()) return sheet
        try {
            sheet.addRule(rules)
        } catch (err: Exception) {
            LOG.warn("kind=markdown css=true failed message=${err.message} rules=$rules", err)
        }
        return sheet
    }

    private fun opts(): MdStyle {
        val base = MdCommon.defaults(style)
        return base.copy(
            font = fontOverride.value ?: base.font,
            foreground = foregroundOverride.value ?: base.foreground,
            background = backgroundOverride.value ?: base.background,
            linkColor = linkColorOverride.value ?: base.linkColor,
            codeBg = codeBgOverride.value ?: base.codeBg,
            preBg = preBgOverride.value ?: base.preBg,
            preFg = preFgOverride.value ?: base.preFg,
            codeFont = codeFontOverride.value ?: base.codeFont,
            quoteBorder = quoteBorderOverride.value ?: base.quoteBorder,
            quoteFg = quoteFgOverride.value ?: base.quoteFg,
            tableBorder = tableBorderOverride.value ?: base.tableBorder,
            opaque = opaqueState,
        )
    }

    private fun html(body: String, opts: MdStyle): String = "<html><body>${process(body, opts)}</body></html>"

    private fun process(body: String, opts: MdStyle): String {
        val color = opts.inlineCodeFg.rgb
        val cached = htmlCache
        if (cached != null && cached.body == body && cached.color == color) return cached.html
        val html = MdCommon.inlineCode(body, opts)
        htmlCache = HtmlCache(body, color, html)
        return html
    }

    private data class HtmlCache(val body: String, val color: Int, val html: String)

    private abstract inner class View(
        var desc: Desc,
        val component: JComponent,
        val disposable: Disposable,
    ) {
        val searchId: Int = nextSearchId++
        abstract fun compatible(desc: Desc): Boolean
        abstract fun update(desc: Desc)
        abstract fun style(opts: MdStyle)
        open fun grow(delta: String) = Unit
        open fun searchPane(): JBHtmlPane? = null
    }

    private inner class HtmlView(desc: Desc.Html, private val pane: JBHtmlPane, disposable: Disposable) :
        View(desc, pane, disposable) {
        override fun searchPane(): JBHtmlPane = pane

        override fun compatible(desc: Desc) = desc is Desc.Html

        override fun update(desc: Desc) {
            if (this.desc == desc) return
            this.desc = desc
            pane.text = html((desc as Desc.Html).body, opts())
        }

        override fun style(opts: MdStyle) {
            pane.isOpaque = opts.opaque
            pane.background = opts.background
            pane.reloadCssStylesheets()
            val item = desc as Desc.Html
            pane.text = html(item.body, opts)
        }
    }

    private inner class TableView(desc: Desc.Table, private val pane: JBScrollPane, disposable: Disposable) :
        View(desc, pane, disposable) {
        override fun searchPane(): JBHtmlPane? = pane.viewport.view as? JBHtmlPane

        override fun compatible(desc: Desc) = desc is Desc.Table

        override fun update(desc: Desc) {
            if (this.desc == desc) return
            this.desc = desc
            val inner = pane.viewport.view as? JBHtmlPane ?: return
            inner.text = html((desc as Desc.Table).body, opts())
            pane.revalidate()
        }

        override fun style(opts: MdStyle) {
            styleTablePane(pane, opts)
            val inner = pane.viewport.view as? JBHtmlPane ?: return
            inner.isOpaque = opts.opaque
            inner.background = opts.background
            inner.reloadCssStylesheets()
            inner.text = html((desc as Desc.Table).body, opts)
            pane.revalidate()
        }
    }

    private inner class CodeView(desc: Desc.Code, private val pane: JBScrollPane, disposable: Disposable) :
        View(desc, pane, disposable) {
        init {
            overlay()
        }

        override fun compatible(desc: Desc) = desc is Desc.Code && (this.desc as Desc.Code).kind == desc.kind

        override fun update(desc: Desc) {
            if (this.desc == desc) return
            this.desc = desc
            val item = desc as Desc.Code
            val kind = item.kind as? Kind.Source
            val value = if (kind == null) item.text.trimEnd('\n') else sourceText(item.text, kind)
            val view = pane.viewport.view
            when (view) {
                is CodeField -> view.text = value
                is JBTextArea -> view.text = value
            }
            if (view is JComponent) {
                sizeCodeField(view, value)
                sizeCodePane(pane, view)
            }
            overlay()
        }

        /** Applies unified-diff coloring on top of a `diff`/`patch` block; a no-op otherwise. */
        private fun overlay() {
            val kind = (desc as Desc.Code).kind
            if (kind !is Kind.Source || kind.highlight == Highlight.None) return
            val field = pane.viewport.view as? CodeField ?: return
            val editor = field.getEditor(true) ?: return
            if (kind.highlight == Highlight.DiffPure) {
                MdDiffHighlight.applyPure(editor, (desc as Desc.Code).text.trimEnd('\n'))
                return
            }
            MdDiffHighlight.apply(editor, field.text)
        }

        override fun grow(delta: String) {
            val item = desc as Desc.Code
            update(item.copy(text = item.text + delta))
        }

        override fun style(opts: MdStyle) {
            styleCodePane(pane, opts)
            val view = pane.viewport.view
            when (view) {
                is CodeField -> {
                    view.font = style.editorFont
                    view.background = opts.preBg
                    view.getEditor(false)?.let { ed -> applyEditorChrome(ed, opts, view.soft) }
                }
                is JBTextArea -> styleTextArea(view, opts)
            }
            if (view is JComponent) {
                val text = fieldText(view)
                sizeCodeField(view, text)
                sizeCodePane(pane, view)
            }
            overlay()
        }
    }

    private inner class DiagramView(desc: Desc.Code, kind: Kind.Diagram, disposable: Disposable) :
        View(desc, DiagramBlock(), disposable) {
        private val root = component as DiagramBlock
        private val codePane = codeBlock(desc.text, Kind.Source(kind.file), disposable)
        private val panel = DiagramPanel(palette(opts()))
        private val label = JBLabel(KiloBundle.message("diagram.rendering")).apply {
            foreground = SessionUiStyle.Text.Secondary.foreground()
        }
        private var hash = 0
        private var gen = 0
        private var font = spec().font
        private val click = object : MouseAdapter() {
            override fun mouseClicked(e: MouseEvent) {
                if (e.button != MouseEvent.BUTTON1 || e.clickCount != 1) return
                if (!panel.isVisible) return
                openDiagramWindow(panel, (this@DiagramView.desc as Desc.Code).text)
            }
        }

        init {
            panel.background = opts().preBg
            panel.isVisible = false
            panel.cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
            panel.toolTipText = KiloBundle.message("diagram.viewer.hint")
            panel.addMouseListener(click)
            panel.onFault = { fail(KiloBundle.message("diagram.paint")) }
            Disposer.register(disposable) { panel.removeMouseListener(click) }
            root.next(panel).next(codePane).next(label)
            root.text = { (this.desc as Desc.Code).text }
            // Only offer the picture while the rendered diagram is the thing on screen, so copying the
            // streaming or failed source still copies that source.
            root.image = { panel.takeIf { it.isVisible }?.image() }
            kick()
        }

        override fun compatible(desc: Desc) = desc is Desc.Code && desc.kind is Kind.Diagram

        override fun update(desc: Desc) {
            if (this.desc == desc) return
            this.desc = desc
            updateCode((desc as Desc.Code).text)
            kick()
        }

        override fun grow(delta: String) {
            val item = desc as Desc.Code
            update(item.copy(text = item.text + delta, open = true))
        }

        override fun style(opts: MdStyle) {
            styleCodePane(codePane, opts)
            val view = codePane.viewport.view
            when (view) {
                is CodeField -> {
                    view.font = style.editorFont
                    view.background = opts.preBg
                    view.getEditor(false)?.let { ed -> applyEditorChrome(ed, opts, view.soft) }
                }
                is JBTextArea -> styleTextArea(view, opts)
            }
            if (view is JComponent) {
                sizeCodeField(view, fieldText(view))
                sizeCodePane(codePane, view)
            }
            panel.background = opts.preBg
            panel.palette(palette(opts))
            val next = spec().font
            if (font == next) return
            font = next
            hash = 0
            kick()
        }

        private fun kick() {
            val item = desc as Desc.Code
            if (!Registry.`is`("kilo.diagram.inline.enabled", true)) {
                status("")
                showSource()
                return
            }
            if (item.open) {
                showSource()
                status(KiloBundle.message("diagram.rendering"))
                return
            }
            val code = item.text.hashCode()
            if (hash == code) return
            hash = code
            status(KiloBundle.message("diagram.rendering"))
            val seq = ++gen
            service<Diagrams>().render(item.text, spec(), disposable) { out ->
                if (seq != gen) return@render
                when (out) {
                    is Out.Ok -> ok(out)
                    is Out.Err -> fail(out)
                }
            }
        }

        private fun ok(out: Out.Ok) {
            panel.art(out.art)
            showDiagram()
            status("")
            root.revalidate()
            root.repaint()
        }

        /**
         * A diagram type this engine does not draw is not a broken diagram, so it reads as a note rather
         * than an error. `classDiagram`, `stateDiagram` and friends are common in model output and marking
         * every one of them red would report working markdown as a failure.
         */
        private fun fail(out: Out.Err) {
            if (out.fault == Fault.Unsupported) {
                status(KiloBundle.message("diagram.unsupported"))
                showSource()
                root.revalidate()
                root.repaint()
                return
            }
            fail(out.message)
        }

        private fun fail(message: String) {
            val text = message.ifBlank { KiloBundle.message("diagram.rendering") }
            status(KiloBundle.message("diagram.error", text), true)
            showSource()
            root.revalidate()
            root.repaint()
        }

        private fun showDiagram() {
            panel.isVisible = true
            codePane.isVisible = false
        }

        private fun showSource() {
            panel.isVisible = false
            codePane.isVisible = true
        }

        private fun status(text: String, error: Boolean = false) {
            label.text = text
            label.foreground = if (error) UiStyle.Colors.errorLabelForeground() else SessionUiStyle.Text.Secondary.foreground()
            label.isVisible = text.isNotEmpty()
        }

        private fun updateCode(text: String) {
            val value = text.trimEnd('\n')
            val view = codePane.viewport.view
            when (view) {
                is CodeField -> view.text = value
                is JBTextArea -> view.text = value
            }
            if (view is JComponent) {
                sizeCodeField(view, value)
                sizeCodePane(codePane, view)
            }
        }
    }

    private inner class TermView(desc: Desc.Code, private val pane: JBScrollPane, disposable: Disposable) :
        View(desc, pane, disposable) {
        override fun compatible(desc: Desc) = desc is Desc.Code && (this.desc as Desc.Code).kind == desc.kind

        override fun update(desc: Desc) {
            if (this.desc == desc) return
            this.desc = desc
            val item = desc as Desc.Code
            val kind = item.kind as Kind.Terminal
            val term = MdTerminal.decode(item.text, kind.stream)
            val value = shellDisplay(term, kind.mode)
            val view = pane.viewport.view as? CodeField ?: return
            view.text = value.text
            sizeCodeField(view, value.text)
            sizeCodePane(pane, view)
            applyTerm(view, term, kind.mode, value)
        }

        override fun style(opts: MdStyle) {
            styleCodePane(pane, opts)
            val view = pane.viewport.view as? CodeField ?: return
            val item = desc as Desc.Code
            val kind = item.kind as Kind.Terminal
            view.font = style.editorFont
            view.background = opts.preBg
            view.getEditor(false)?.let { ed -> applyEditorChrome(ed, opts, view.soft) }
            val term = MdTerminal.decode(item.text, kind.stream)
            val value = shellDisplay(term, kind.mode)
            if (view.text != value.text) view.text = value.text
            sizeCodeField(view, value.text)
            sizeCodePane(pane, view)
            applyTerm(view, term, kind.mode, value)
        }

        override fun grow(delta: String) {
            val item = desc as Desc.Code
            update(item.copy(text = item.text + delta))
        }
    }
}
