// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.app.Activity
import android.app.AlertDialog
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
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import dev.pdfblitzkrieg.core.Block
import dev.pdfblitzkrieg.core.Meta
import dev.pdfblitzkrieg.core.PageContent
import dev.pdfblitzkrieg.core.PageContentContract
import dev.pdfblitzkrieg.core.TextRun
import org.json.JSONObject
import java.io.File
import kotlin.math.roundToInt

class MainActivity : Activity() {
    private val tokens by lazy { TokenStore(this) }
    private val worker = java.util.concurrent.Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "blitzkrieg-ui-cleanup").apply { isDaemon = true }
    }
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var statusValue: TextView
    private lateinit var portValue: TextView
    private lateinit var tokenValue: TextView
    private lateinit var toggleButton: Button
    private lateinit var outputValue: TextView
    private lateinit var cleanupValue: TextView
    private lateinit var openButton: Button
    private lateinit var sampleButton: Button
    private lateinit var sharedButton: Button
    private lateinit var sharedSection: LinearLayout
    private lateinit var sharedPreview: TextView
    private var sharedPayload: SharedPayload? = null
    private var sharedPayloadPersisted = false
    private var pendingPairingToken: String? = null
    private var pendingPairingOrigin: String? = null
    private var suppressForegroundBridgeAutoRestore = false
    private var lastUri: Uri? = null
    private var cleanupRunning = false
    private var pairingDialog: AlertDialog? = null
    /** Monotonic main-thread counter of completed handleIntent calls (read by instrumentation tests). */
    @Volatile internal var handledIntentSeq: Long = 0L
        private set

    private val directStateListener: (DirectPdfRunner.State) -> Unit = { state ->
        handler.post {
            if (isFinishing) return@post
            if (!::outputValue.isInitialized) return@post
            outputValue.text = state.statusText
            lastUri = state.lastUri?.let(Uri::parse)
            openButton.visibility = if (state.openVisible) View.VISIBLE else View.GONE
            renderDirectButtons(state.running)
        }
    }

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
        DirectPdfRunner.addListener(directStateListener)
        suppressForegroundBridgeAutoRestore = savedInstanceState?.getBoolean(STATE_SUPPRESS_BRIDGE_AUTO_RESTORE, false) ?: false
        if (savedInstanceState == null) {
            handleIntent(intent)
        } else {
            if (!restoreSharedPayload(savedInstanceState)) {
                // Persistence may have failed or the snapshot may be missing: recover from the current Intent, never a stale file.
                ShareInlet.extract(intent)?.let { payload -> showSharedPayload(payload, notify = false, persist = true) }
            }
            restorePendingPairing(savedInstanceState)
            if (shouldSuppressForegroundAutoRestoreForIntent(intent)) suppressForegroundBridgeAutoRestore = true
        }
        maybeAutoRestoreBridge()
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        maybeAutoRestoreBridge()
        handler.removeCallbacks(refresh)
        handler.post(refresh)
    }

    private fun maybeAutoRestoreBridge() {
        if (shouldAutoRestoreBridgeOnForeground(
                BridgeForegroundService.running,
                BridgeForegroundService.manuallyStopped,
                suppressForegroundBridgeAutoRestore,
            )
        ) {
            BridgeForegroundService.start(this, manual = false)
        }
    }

    private fun shouldSuppressForegroundAutoRestoreForIntent(target: Intent?): Boolean {
        if (target == null || !DeepLinkInlet.isGenerate(target)) return false
        val mode = decideBridgePairing(tokens.token(), DeepLinkInlet.rawToken(target)).mode
        return deepLinkSuppressesForegroundAutoRestore(true, mode)
    }

    override fun onPause() {
        handler.removeCallbacks(refresh)
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (sharedPayload != null && sharedPayloadPersisted) outState.putBoolean(STATE_SHARED_PAYLOAD, true)
        outState.putBoolean(STATE_SUPPRESS_BRIDGE_AUTO_RESTORE, suppressForegroundBridgeAutoRestore)
        pendingPairingToken?.let { candidate ->
            outState.putString(STATE_PENDING_PAIRING_TOKEN, candidate)
            outState.putString(STATE_PENDING_PAIRING_ORIGIN, pendingPairingOrigin)
        }
    }

    override fun onDestroy() {
        pairingDialog?.dismiss()
        pairingDialog = null
        // Direct PDF tasks belong to DirectPdfRunner (process-scoped) and intentionally survive rotation.
        DirectPdfRunner.removeListener(directStateListener)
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
            } else {
                suppressForegroundBridgeAutoRestore = false
                BridgeForegroundService.start(this, manual = true)
            }
            handler.postDelayed({ updateStatus() }, 500)
        }
        bridgeCard += toggleButton
        content += bridgeCard

        val security = card()
        security += text("访问令牌", 17, INK, true)
        security += text("本地桥默认关闭，需手动点击「启动本地桥」或确认令牌配对后才会开启。仅监听 127.0.0.1 回环，校验令牌与 Origin 来源，不向普通网页开放跨域读取。深链只有携带与当前一致的令牌时才直接启动；无令牌或无效令牌深链只提示手动启动，本次前台会话不会自动开桥（也不触发系统回收后的前台自动恢复）。", 13, MUTED)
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
        security += action("手动配对令牌", false) { showManualPairingDialog() }
        security += action("重新生成令牌", false) {
            tokenValue.text = tokens.regenerate()
            toast("新令牌已生效，请同步更新油猴脚本")
        }
        content += security

        val generateCard = card()
        generateCard += text("验证核心引擎", 17, INK, true)
        generateCard += text("生成一份含标题、长段落和表格的 3 页测试文档，直接写入 Downloads / PDF Blitzkrieg。", 13, MUTED)
        sampleButton = action("生成测试 PDF", true) { onDirectButtonClicked(isSample = true) }
        generateCard += sampleButton
        outputValue = text(DirectPdfRunner.currentState().statusText, 13, MUTED).apply { id = R.id.output_status }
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
        sharedButton = action("生成分享内容 PDF", true) { onDirectButtonClicked(isSample = false) }
        sharedSection += sharedButton
        content += sharedSection

        val browser = card()
        browser += text("浏览器接入", 17, INK, true)
        browser += text("1. 安装并启用 v0.4.0-rc.13 油猴脚本；在 App 中手动启动本地桥（默认关闭）。\n2. 复制上方令牌，在脚本菜单中设置；也可点网页生成链接拉起确认配对（替换令牌需手动确认）。\n3. 回到网页，点击右下角「生成 PDF」。\n\n浏览器必须与 App 位于同一台 Android 设备；电脑浏览器不能用 127.0.0.1 访问手机。Chrome Android 不支持扩展时，直接使用系统「分享 → PDF Blitzkrieg」。若浏览器要求本地网络访问（LNA），请仅允许本机回环连接。", 14, MUTED).apply { setLineSpacing(0f, 1.3f) }
        browser += action("分享油猴脚本", false) { shareUserscript() }
        content += browser

        val modesCard = card()
        modesCard += text("采集模式与限制（v0.4.0）", 17, INK, true)
        modesCard += text(
            "只接受 Contract v4（旧版 v1/v2/v3 会提示升级）。默认采用 document 包络：滚动触发懒加载后回顶、冻结动画、固定元素只入账一次、高度上限 20000px 或 200 页，截断必带 CONTENT_TRUNCATED 账本与覆盖率。\n\n" +
                "• 语义模式（默认）：文字可选可搜、链接与书签可点、支持部分表单域，体积小；跨域 iframe、封闭 Shadow DOM、Canvas/WebGL 内部文字和复杂 CSS 可能缺失或降级，命中风险特征时会先说明差异与代价并由你选择，所有降级写入 losses 账本。\n" +
                "• 视觉完备模式：仅在已验证的受信任栅格截图面下承诺合成像素保真（叠加可搜索文字层）；当前无受信任面的环境会明确提示不可用，不会拿 SVG 克隆冒充原网页像素。\n\n" +
                "颜色默认按 sRGB 输出；广色域/ICC 宽色域入口在真机与阅读器验证前不开放。书签、链接在端内由 PDFBox 后处理写入并回读自验。",
            13, MUTED,
        ).apply { setLineSpacing(0f, 1.28f) }
        content += modesCard

        content += text("零遥测 · 不监听局域网 · 不按 URL 重新抓取\nv${BuildConfig.VERSION_NAME} / Contract v4 / Android 8.0+", 12, MUTED).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(22), 0, 0)
        }
        renderDirectButtons(DirectPdfRunner.currentState().running)
        updateStatus()
        return scroll
    }

    private fun showSharedPayload(payload: SharedPayload, notify: Boolean, persist: Boolean) {
        sharedPayload = payload
        sharedPayloadPersisted = if (persist) persistSharedPayload(payload) else true
        sharedSection.visibility = View.VISIBLE
        sharedPreview.text = payload.text.take(1_200)
        if (notify) {
            if (persist && !sharedPayloadPersisted) {
                toast("已接收内容，但临时快照写入失败；旋转屏幕时将从原分享 Intent 恢复")
            } else {
                toast(if (payload.truncatedInput) "已接收内容（超长部分已按预算截断），请确认后生成" else "已接收内容，请确认后生成")
            }
        }
    }

    private fun persistSharedPayload(payload: SharedPayload): Boolean {
        // Keep the up-to-1M-char body out of the Binder transaction buffer used by saved state.
        val target = File(filesDir, SHARED_PAYLOAD_FILE)
        val temp = File(filesDir, "$SHARED_PAYLOAD_FILE.tmp")
        return try {
            val json = JSONObject()
                .put("title", payload.title)
                .put("text", payload.text)
                .put("truncated", payload.truncatedInput)
            temp.writeText(json.toString(), Charsets.UTF_8)
            if (temp.renameTo(target)) {
                true
            } else {
                target.writeText(json.toString(), Charsets.UTF_8)
                temp.delete()
                true
            }
        } catch (_: Throwable) {
            temp.delete()
            // Never let a stale snapshot from an earlier share masquerade as the current one.
            target.delete()
            false
        }
    }

    private fun restoreSharedPayload(savedInstanceState: Bundle): Boolean {
        if (!savedInstanceState.getBoolean(STATE_SHARED_PAYLOAD, false)) return false
        val file = File(filesDir, SHARED_PAYLOAD_FILE)
        if (!file.exists()) return false
        return try {
            val json = JSONObject(file.readText(Charsets.UTF_8))
            val text = json.optString("text", "")
            if (text.isEmpty()) return false
            showSharedPayload(
                SharedPayload(
                    json.optString("title", "Shared page"),
                    text,
                    json.optBoolean("truncated", false),
                ),
                notify = false,
                persist = false,
            )
            true
        } catch (_: Throwable) { false }
    }

    private fun restorePendingPairing(savedInstanceState: Bundle) {
        val candidate = savedInstanceState.getString(STATE_PENDING_PAIRING_TOKEN) ?: return
        val origin = savedInstanceState.getString(STATE_PENDING_PAIRING_ORIGIN) ?: "外部应用"
        val currentToken = tokens.token()
        val decision = decideBridgePairing(currentToken, candidate)
        if (decision.mode == PairingMode.CONFIRM_REQUIRED) {
            showPairingConfirmationDialog(candidate, origin, currentToken)
        }
    }

    private fun showPairingConfirmationDialog(candidate: String, origin: String, currentToken: String) {
        if (pairingDialog?.isShowing == true) {
            toast("已有令牌替换确认对话框，请先处理后再发起新的配对请求")
            return
        }
        pendingPairingToken = candidate
        pendingPairingOrigin = origin
        val dialog = AlertDialog.Builder(this)
            .setTitle("是否用新令牌替换当前令牌？")
            .setMessage(
                "来源：$origin\n\n" +
                    "当前令牌尾号：…${currentToken.takeLast(6)}\n" +
                    "新令牌尾号：…${candidate.takeLast(6)}\n\n" +
                    "只有你确认替换后，新令牌才会写入并用于本地桥；未确认前当前令牌保持不变。",
            )
            .setPositiveButton("替换并启动") { _, _ ->
                try {
                    tokens.adopt(candidate)
                    tokenValue.text = candidate
                    BridgeForegroundService.start(this, manual = true)
                    toast("已替换令牌并启动本地桥")
                } catch (error: Throwable) {
                    toast("令牌替换失败：请检查令牌格式（32–128 位 ASCII 字母、数字、- 或 _）")
                }
            }
            .setNegativeButton("保留原令牌启动") { _, _ ->
                BridgeForegroundService.start(this, manual = true)
                toast("已保留原令牌启动本地桥")
            }
            .setNeutralButton("取消", null)
            .setOnDismissListener {
                pairingDialog = null
                pendingPairingToken = null
                pendingPairingOrigin = null
            }
            .create()
        pairingDialog = dialog
        dialog.setCancelable(false)
        dialog.show()
    }

    /**
     * Deep-link start policy (W17 default-off bridge): START_ONLY runs only when the deep link
     * explicitly carries a valid token equal to the current token. Tokenless or invalid-token deep
     * links never auto-start the bridge and instead prompt the user to start or pair manually; they
     * also suppress onCreate/onResume manual=false foreground auto-restore for this session (#154).
     */
    private fun handleIntent(intent: Intent) {
        try {
            ShareInlet.extract(intent)?.let { payload -> showSharedPayload(payload, notify = true, persist = true) }
            if (DeepLinkInlet.isGenerate(intent)) {
                val currentToken = tokens.token()
                val decision = decideBridgePairing(currentToken, DeepLinkInlet.rawToken(intent))
                suppressForegroundBridgeAutoRestore = deepLinkSuppressesForegroundAutoRestore(true, decision.mode)
                when (decision.mode) {
                    PairingMode.START_ONLY -> {
                        toast("深链令牌与当前令牌一致，本地桥已启动，正在等待浏览器自动重连")
                        BridgeForegroundService.start(this, manual = true)
                    }
                    PairingMode.MANUAL_START_REQUIRED -> {
                        toast(
                            if (decision.invalidTokenProvided) {
                                "深链令牌格式无效（需 32–128 位 ASCII 字母、数字、- 或 _），未自动启动本地桥；如需开启请手动点击「启动本地桥」"
                            } else {
                                "深链未携带令牌，未自动启动本地桥；如需开启请手动点击「启动本地桥」或确认令牌配对"
                            },
                        )
                    }
                    PairingMode.CONFIRM_REQUIRED -> {
                        val candidate = decision.candidateToken ?: return
                        val origin = intent.data?.let { "${it.scheme}://${it.host}" } ?: "外部应用"
                        showPairingConfirmationDialog(candidate, origin, currentToken)
                    }
                }
            }
        } finally {
            // Increment only after handling this Intent has completed (no production behavior branch).
            handledIntentSeq++
        }
    }

    private fun showManualPairingDialog() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            hint = "粘贴 32–128 位 ASCII 令牌（字母、数字、- 或 _）"
            setTextColor(INK)
        }
        val container = LinearLayout(this).apply {
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        AlertDialog.Builder(this)
            .setTitle("手动配对桥令牌")
            .setMessage("请输入油猴脚本菜单中显示的令牌，确认后立即生效。")
            .setView(container)
            .setPositiveButton("保存令牌") { _, _ ->
                val candidate = input.text.toString().trim()
                try {
                    tokens.adopt(candidate)
                    tokenValue.text = candidate
                    toast("令牌已更新并立即生效")
                } catch (error: Throwable) {
                    toast("令牌格式无效：需 32–128 位字母、数字、- 或 _")
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun updateStatus() {
        if (!::statusValue.isInitialized) return
        val running = BridgeForegroundService.running
        statusValue.text = if (running) "桥已运行" else "桥未运行"
        statusValue.setTextColor(if (running) Color.rgb(52, 211, 153) else INK)
        portValue.text = when {
            running -> "http://127.0.0.1:${BridgeForegroundService.port} · Contract v4"
            BridgeForegroundService.lastError != null -> "提示：${BridgeForegroundService.lastError}"
            else -> "启动后顺序探测端口 47500–47510"
        }
        toggleButton.text = if (running) "停止本地桥" else "启动本地桥"
    }

    private fun renderDirectButtons(running: Boolean) {
        if (::sampleButton.isInitialized) {
            sampleButton.text = if (running) "取消正在生成的 PDF" else "生成测试 PDF"
            sampleButton.isEnabled = true
        }
        if (::sharedButton.isInitialized) {
            sharedButton.text = if (running) "取消正在生成的 PDF" else "生成分享内容 PDF"
            sharedButton.isEnabled = true
        }
    }

    private fun onDirectButtonClicked(isSample: Boolean) {
        if (DirectPdfRunner.currentState().running) {
            DirectPdfRunner.cancelCurrent()
            return
        }
        val started = DirectPdfRunner.start(
            applicationContext,
            contractProvider = if (isSample) ({ testContract() }) else ({ sharedPayload?.toContract() ?: testContract() }),
            onCommitted = {
                handler.post { if (!isFinishing) toast("PDF 已写入下载目录") }
            },
        )
        if (!started) toast("已有 PDF 正在生成")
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
                    cleanupValue.text = "清理失败，请稍后重试"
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
        private const val SHARED_PAYLOAD_FILE = "direct-share-payload.json"
        private const val STATE_SHARED_PAYLOAD = "shared_payload_present"
        private const val STATE_PENDING_PAIRING_TOKEN = "pending_pairing_token"
        private const val STATE_PENDING_PAIRING_ORIGIN = "pending_pairing_origin"
        private const val STATE_SUPPRESS_BRIDGE_AUTO_RESTORE = "suppress_bridge_auto_restore"
    }
}

private operator fun LinearLayout.plusAssign(view: View) { addView(view) }
