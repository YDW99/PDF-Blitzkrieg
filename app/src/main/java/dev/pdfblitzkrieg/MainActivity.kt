package dev.pdfblitzkrieg

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import dev.pdfblitzkrieg.bridge.OutputTransaction
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.GenerationOptions
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.PdfForge
import dev.pdfblitzkrieg.core.RenderTask
import dev.pdfblitzkrieg.core.TextRun
import java.util.concurrent.Executors
import kotlin.math.roundToInt

class MainActivity : Activity() {
    private val tokens by lazy { TokenStore(this) }
    private val worker = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var statusValue: TextView
    private lateinit var portValue: TextView
    private lateinit var tokenValue: TextView
    private lateinit var toggleButton: Button
    private lateinit var outputValue: TextView
    private lateinit var cleanupValue: TextView
    private lateinit var openButton: Button
    private lateinit var sharedSection: LinearLayout
    private lateinit var sharedPreview: TextView
    private var sharedPayload: SharedPayload? = null
    private var lastUri: Uri? = null
    private var directTask: RenderTask? = null
    private var cleanupRunning = false

    private val refresh = object : Runnable {
        override fun run() {
            updateStatus()
            handler.postDelayed(this, 1_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(8, 15, 28)
        window.navigationBarColor = Color.rgb(8, 15, 28)
        setContentView(buildContent())
        handleIntent(intent)
        if (!BridgeForegroundService.running) BridgeForegroundService.start(this)
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        if (!BridgeForegroundService.running && !BridgeForegroundService.manuallyStopped) BridgeForegroundService.start(this)
        handler.removeCallbacks(refresh)
        handler.post(refresh)
    }

    override fun onPause() {
        handler.removeCallbacks(refresh)
        super.onPause()
    }

    override fun onDestroy() {
        directTask?.cancel()
        worker.shutdownNow()
        super.onDestroy()
    }

    private fun buildContent(): View {
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(BG)
            clipToPadding = false
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(30), dp(22), dp(36))
        }
        scroll.addView(content, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        content += text("PDF / BLITZKRIEG", 12, ACCENT, true).apply { letterSpacing = 0.18f }
        content += text("把网页直接变成 PDF。", 30, INK, true).apply { setPadding(0, dp(8), 0, 0) }
        content += text("绕过系统打印 Spooler。并行准备、串行写入，内容不离开本机。", 15, MUTED).apply {
            setLineSpacing(0f, 1.25f)
            setPadding(0, dp(8), 0, dp(22))
        }

        val bridgeCard = card()
        bridgeCard += text("LOCAL BRIDGE", 12, ACCENT, true)
        statusValue = text("正在检查…", 22, INK, true)
        bridgeCard += statusValue
        portValue = text("", 14, MUTED)
        bridgeCard += portValue
        toggleButton = action("启动本地桥", true) {
            if (BridgeForegroundService.running) {
                startService(Intent(this, BridgeForegroundService::class.java).setAction(BridgeForegroundService.ACTION_STOP))
            } else BridgeForegroundService.start(this)
            handler.postDelayed({ updateStatus() }, 500)
        }
        bridgeCard += toggleButton
        content += bridgeCard

        val security = card()
        security += text("访问令牌", 17, INK, true)
        security += text("油猴脚本首次连接时需要。仅本机回环可访问；令牌按常量时间比较。", 13, MUTED)
        tokenValue = text(tokens.token(), 13, INK).apply {
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            setPadding(0, dp(12), 0, dp(8))
        }
        security += tokenValue
        security += action("复制令牌", false) {
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("PDF Blitzkrieg token", tokens.token()))
            toast("令牌已复制")
        }
        security += action("重新生成令牌", false) {
            tokenValue.text = tokens.regenerate()
            toast("新令牌已生效，请同步更新油猴脚本")
        }
        content += security

        val generateCard = card()
        generateCard += text("验证核心引擎", 17, INK, true)
        generateCard += text("生成一份含标题、长段落和表格的 3 页测试文档，直接写入 Downloads / PDF Blitzkrieg。", 13, MUTED)
        val sampleButton = action("生成测试 PDF", true) { generate(testContract(), it as Button) }
        generateCard += sampleButton
        outputValue = text("尚未生成", 13, MUTED).apply { id = R.id.output_status }
        generateCard += outputValue
        openButton = action("打开最近生成的 PDF", false) { openLastPdf() }.apply { visibility = View.GONE }
        generateCard += openButton
        content += generateCard

        val cleanupCard = card()
        cleanupCard += text("存储与临时文件", 17, INK, true)
        cleanupCard += text("一键删除本 App 的私有缓存和未提交输出。正在生成的文件会受到保护，已完成的 PDF 不会被删除。", 13, MUTED)
        cleanupCard += action("清理临时文件", false) { cleanupTemporaryFiles(it as Button) }
        cleanupValue = text("尚未手动清理", 13, MUTED).apply { id = R.id.cleanup_status }
        cleanupCard += cleanupValue
        content += cleanupCard

        sharedSection = card().apply { visibility = View.GONE }
        sharedSection += text("已接收分享内容", 17, INK, true)
        sharedPreview = text("", 14, MUTED).apply { maxLines = 5 }
        sharedSection += sharedPreview
        sharedSection += action("生成分享内容 PDF", true) {
            sharedPayload?.let { payload -> generate(payload.toContract(), it as Button) }
        }
        content += sharedSection

        val browser = card()
        browser += text("浏览器接入", 17, INK, true)
        browser += text("1. 安装并启用油猴脚本；打开本 App 会自动启动本地桥。\n2. 复制上方令牌，在脚本菜单中设置。\n3. 回到网页，点击右下角「生成 PDF」。\n\n浏览器必须与 App 位于同一台 Android 设备；电脑浏览器不能用 127.0.0.1 访问手机。Chrome Android 不支持扩展时，直接使用系统「分享 → PDF Blitzkrieg」。若浏览器要求本地网络访问（LNA），请仅允许本机回环连接。", 14, MUTED).apply { setLineSpacing(0f, 1.3f) }
        browser += action("分享油猴脚本", false) { shareUserscript() }
        content += browser

        content += text("零遥测 · 不监听局域网 · 不按 URL 重新抓取\nv${BuildConfig.VERSION_NAME} / Contract v1／v2／v3 / Android 8.0+", 12, MUTED).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(22), 0, 0)
        }
        updateStatus()
        return scroll
    }

    private fun handleIntent(intent: Intent) {
        ShareInlet.extract(intent)?.let { payload ->
            sharedPayload = payload
            sharedSection.visibility = View.VISIBLE
            sharedPreview.text = payload.text.take(1_200)
            toast("已接收内容，请确认后生成")
        }
        if (DeepLinkInlet.isGenerate(intent)) {
            DeepLinkInlet.token(intent)?.let {
                tokens.adopt(it)
                tokenValue.text = it
            }
            BridgeForegroundService.start(this)
            toast("本地桥已启动，正在等待浏览器自动重连")
        }
    }

    private fun updateStatus() {
        if (!::statusValue.isInitialized) return
        val running = BridgeForegroundService.running
        statusValue.text = if (running) "桥已运行" else "桥未运行"
        statusValue.setTextColor(if (running) Color.rgb(52, 211, 153) else INK)
        portValue.text = when {
            running -> "http://127.0.0.1:${BridgeForegroundService.port} · Contract v1／v2／v3"
            BridgeForegroundService.lastError != null -> "启动失败：${BridgeForegroundService.lastError}"
            else -> "启动后顺序探测端口 47500–47510"
        }
        toggleButton.text = if (running) "停止本地桥" else "启动本地桥"
    }

    private fun generate(contract: PageContentContract, button: Button) {
        if (directTask != null) {
            toast("已有 PDF 正在生成")
            return
        }
        val task = RenderTask()
        directTask = task
        button.isEnabled = false
        outputValue.text = "正在准备页面并串行写入…"
        worker.execute {
            var transaction: OutputTransaction? = null
            var committed = false
            try {
                task.cancellation.throwIfCancelled()
                val activeTransaction = OutputStore(applicationContext).create(contract.meta.title)
                transaction = activeTransaction
                val stats = activeTransaction.outputStream.use {
                    PdfForge.generate(
                        contract, it,
                        options = GenerationOptions(
                            visualTextAssets = applicationContext.assets,
                            linkContext = applicationContext,
                            temporaryDirectory = cacheDir,
                        ),
                        task = task,
                    )
                }
                task.cancellation.throwIfCancelled()
                val result = activeTransaction.commit(stats)
                committed = true
                lastUri = Uri.parse(result.uri)
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    outputValue.text = "已生成 ${result.pages} 页 · ${(result.sizeBytes / 1024.0).roundToInt()} KiB · ${result.durationMs} ms"
                    openButton.visibility = View.VISIBLE
                    button.isEnabled = true
                    toast("PDF 已写入下载目录")
                }
            } catch (error: Throwable) {
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    outputValue.text = if (task.isCancellationRequested) "已取消，未完成文件已清理" else "生成失败：${error.message ?: error.javaClass.simpleName}"
                    button.isEnabled = true
                }
            } finally {
                if (!committed) try { transaction?.abort() } catch (_: Throwable) { }
                directTask = null
            }
        }
    }

    private fun cleanupTemporaryFiles(button: Button) {
        if (cleanupRunning) return
        cleanupRunning = true
        button.isEnabled = false
        cleanupValue.text = "正在清理；活动 PDF 写入会受到保护…"
        worker.execute {
            val result = try { OutputStore.cleanupTemporaryFiles(applicationContext) } catch (error: Throwable) {
                runOnUiThread {
                    if (isDestroyed) return@runOnUiThread
                    cleanupValue.text = "清理失败：${error.message ?: error.javaClass.simpleName}"
                    button.isEnabled = true
                    cleanupRunning = false
                }
                return@execute
            }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                cleanupValue.text = "已删除 ${result.deletedFiles} 个临时文件 · 释放 ${formatBytes(result.reclaimedBytes)}\n" +
                    "跳过活动输出 ${result.skippedActive} 项 · 失败 ${result.failures} 项"
                button.isEnabled = true
                cleanupRunning = false
                toast(if (result.failures == 0) "临时文件清理完成" else "清理完成，${result.failures} 项未能删除")
            }
        }
    }

    private fun formatBytes(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> "${(bytes / 1024.0 / 1024.0 * 10).roundToInt() / 10.0} MiB"
        bytes >= 1024 -> "${(bytes / 1024.0 * 10).roundToInt() / 10.0} KiB"
        else -> "$bytes B"
    }

    private fun openLastPdf() {
        val uri = lastUri ?: return
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/pdf").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try { startActivity(view) } catch (_: ActivityNotFoundException) { toast("设备上没有 PDF 查看器，可在下载目录打开") }
    }

    private fun shareUserscript() {
        val script = resources.openRawResource(R.raw.blitzkrieg_extractor_user).bufferedReader().use { it.readText() }
        val share = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "Blitzkrieg-Extractor.user.js")
            putExtra(Intent.EXTRA_TEXT, script)
        }
        startActivity(Intent.createChooser(share, "分享油猴脚本"))
    }

    private fun testContract() = PageContentContract(
        Meta("PDF Blitzkrieg 验证文档"),
        listOf(
            PageContent(listOf(
                Block.Heading(1, "原生 PDF，不经过 Spooler"),
                Block.Paragraph(listOf(TextRun("这份文档由 Android PdfDocument 直接写入。准备阶段可并行，PdfDocument 只存在于唯一 writer 线程。", size = 16f))),
                Block.Table(listOf(listOf("公理", "实现"), listOf("A2", "单线程写入"), listOf("A4", "有界背压"), listOf("A3", "GC 强引用")), true),
            )),
            PageContent(listOf(
                Block.Heading(2, "自动分页"),
                Block.Paragraph(listOf(TextRun("PDF Blitzkrieg 将网页内容作为版本化契约接收，不重新抓取 URL。 ".repeat(22), size = 15f))),
            )),
            PageContent(listOf(
                Block.Heading(2, "验证完成"),
                Block.Paragraph(listOf(TextRun("若你能读到这一页，核心生成、Downloads 输出与 App 调用链已经跑通。", bold = true, size = 17f, color = "#0f766e"))),
            )),
        ),
        emptyMap(),
    )

    private fun card() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(18), dp(18), dp(18), dp(18))
        background = GradientDrawable().apply {
            color = ColorStateList.valueOf(CARD)
            cornerRadius = dp(18).toFloat()
            setStroke(dp(1), BORDER)
        }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(14) }
    }

    private fun action(label: String, primary: Boolean, onClick: (View) -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(if (primary) Color.rgb(8, 15, 28) else INK)
        minHeight = dp(52)
        val shape = GradientDrawable().apply {
            color = ColorStateList.valueOf(if (primary) ACCENT else BUTTON)
            cornerRadius = dp(12).toFloat()
            if (!primary) setStroke(dp(1), BORDER)
        }
        background = RippleDrawable(ColorStateList.valueOf(ACCENT), shape, null)
        setOnClickListener(onClick)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) }
    }

    private fun text(value: String, size: Int, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (bold) typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        setPadding(0, dp(5), 0, dp(5))
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        private val BG = Color.rgb(8, 15, 28)
        private val CARD = Color.rgb(17, 29, 48)
        private val BORDER = Color.rgb(42, 58, 82)
        private val INK = Color.rgb(239, 245, 255)
        private val MUTED = Color.rgb(174, 190, 211)
        private val ACCENT = Color.rgb(251, 191, 36)
        private val BUTTON = Color.rgb(25, 40, 63)
    }
}

private operator fun LinearLayout.plusAssign(view: View) { addView(view) }
