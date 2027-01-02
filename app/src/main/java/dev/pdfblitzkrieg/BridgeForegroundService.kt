// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import android.widget.Toast
import dev.pdfblitzkrieg.bridge.AuditRecordStore
import dev.pdfblitzkrieg.bridge.BridgeServer
import dev.pdfblitzkrieg.bridge.JobStore
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class BridgeForegroundService : Service() {
    private var server: BridgeServer? = null
    private var auditStore: AuditRecordStore? = null
    private val serviceExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "blitzkrieg-bridge-service").apply { isDaemon = true }
    }
    private val generation = AtomicInteger(0)
    private val stateLock = Any()

    override fun onCreate() {
        super.onCreate()
        auditStore = runCatching { AuditRecordStore(java.io.File(filesDir, "audit")) }.getOrNull()
        auditStore?.record("bridge_service_created")
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "本地 PDF 桥", NotificationManager.IMPORTANCE_LOW))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Always promote to foreground before any file IO, port probing or MediaStore queries.
        promoteToForeground("正在启动本地桥…")

        if (intent?.action == ACTION_STOP) {
            manuallyStopped = true
            generation.incrementAndGet()
            stopSelf()
            return START_NOT_STICKY
        }

        val manual = intent?.getBooleanExtra(EXTRA_MANUAL, false) == true
        if (manual) manuallyStopped = false
        if (!manual && manuallyStopped) {
            stopSelf()
            return START_NOT_STICKY
        }

        synchronized(stateLock) {
            if (server?.isRunning == true) {
                updateNotification("运行中 · 127.0.0.1:${server!!.boundPort}")
                return START_STICKY
            }
            if (startInFlight) return START_STICKY
            startInFlight = true
        }
        lastError = null
        val expectedGen = generation.get()

        serviceExecutor.execute {
            try {
                try { OutputStore.cleanupOrphans(applicationContext) } catch (_: Throwable) { }
                if (generation.get() != expectedGen || manuallyStopped) {
                    synchronized(stateLock) { startInFlight = false }
                    return@execute
                }
                val tokens = TokenStore(applicationContext)
                val audit = auditStore
                val bridge = BridgeServer(
                    BuildConfig.VERSION_NAME, tokens::token, OutputStore(applicationContext),
                    visualTextAssets = applicationContext.assets,
                    linkContext = applicationContext,
                    temporaryDirectory = cacheDir,
                    jobStore = JobStore(
                        OutputStore(applicationContext),
                        visualTextAssets = applicationContext.assets,
                        linkContext = applicationContext,
                        temporaryDirectory = cacheDir,
                        auditStore = audit,
                    ),
                    auditStore = audit,
                )
                try {
                    bridge.start()
                } catch (error: Throwable) {
                    try { bridge.stop() } catch (_: Throwable) { }
                    throw error
                }
                synchronized(stateLock) {
                    startInFlight = false
                    if (generation.get() != expectedGen || manuallyStopped) {
                        val stopBridge = Runnable { try { bridge.stop() } catch (_: Throwable) { } }
                        try {
                            serviceExecutor.execute(stopBridge)
                        } catch (_: java.util.concurrent.RejectedExecutionException) {
                            // onDestroy() already shut the executor down; still release the socket/threads.
                            Thread(stopBridge, "blitzkrieg-bridge-stop").apply { isDaemon = true }.start()
                        }
                        return@execute
                    }
                    server = bridge
                    activeServer = bridge
                    lastError = null
                }
                auditStore?.record("bridge_service_started", mapOf("port" to (bridge.boundPort ?: 0)))
                updateNotification("运行中 · 127.0.0.1:${bridge.boundPort}")
            } catch (error: Throwable) {
                synchronized(stateLock) {
                    startInFlight = false
                    // #154: a failed bridge bind/start must never leave manual=false auto-resume armed.
                    manuallyStopped = true
                    lastError = "本地桥启动失败（错误类别 ${error.javaClass.simpleName}），请确认无其他实例占用端口"
                    if (activeServer === server) activeServer = null
                    server = null
                }
                updateNotification("本地桥启动失败，请打开 App 重试")
                Handler(Looper.getMainLooper()).post { if (!isDestroyedCompat) stopSelf() }
            }
        }
        return START_STICKY
    }

    @Volatile private var isDestroyedCompat: Boolean = false

    private fun promoteToForeground(text: String) {
        val notification = notification(text)
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(ID, notification)
            }
        } catch (error: Exception) {
            Log.e(TAG, "startForeground failed code=" + error.javaClass.simpleName)
            lastError = "前台服务受限（${error.javaClass.simpleName}），请打开 App 后重试"
        }
    }

    private fun updateNotification(text: String) {
        try {
            getSystemService(NotificationManager::class.java).notify(ID, notification(text))
        } catch (error: Throwable) {
            Log.w(TAG, "notification update failed code=" + error.javaClass.simpleName)
        }
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 2, Intent(this, BridgeForegroundService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("PDF Blitzkrieg")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "停止", stop).build())
            .build()
    }

    @SuppressLint("Override")
    override fun onTimeout(startId: Int, fgsType: Int) {
        lastError = "达到系统 6 小时运行配额，请点按重启本地桥"
        manuallyStopped = true
        generation.incrementAndGet()
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Throwable) { }
        stopSelf()
        super.onTimeout(startId, fgsType)
    }

    override fun onDestroy() {
        auditStore?.record("bridge_service_stopped")
        isDestroyedCompat = true
        generation.incrementAndGet()
        val oldServer: BridgeServer?
        synchronized(stateLock) {
            oldServer = server
            server = null
            startInFlight = false
            if (activeServer === oldServer) activeServer = null
        }
        // Socket/thread shutdown can wait up to ~1.5s inside JobStore; never block main onDestroy.
        val exec = serviceExecutor
        exec.execute { try { oldServer?.stop() } catch (_: Throwable) { } }
        exec.shutdown()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "BridgeForegroundService"
        const val ACTION_STOP = "dev.pdfblitzkrieg.action.STOP_BRIDGE"
        private const val EXTRA_MANUAL = "dev.pdfblitzkrieg.extra.MANUAL_START"
        private const val CHANNEL = "local-bridge"
        private const val ID = 47001

        @Volatile var activeServer: BridgeServer? = null; private set
        @Volatile var lastError: String? = null; private set
        /** W17: local bridge is opt-in and stays off by default until explicitly started by the user. */
        @Volatile var manuallyStopped: Boolean = true; private set
        @Volatile private var startInFlight: Boolean = false
        val port: Int? get() = activeServer?.boundPort
        val running: Boolean get() = activeServer?.isRunning == true

        fun start(context: Context, manual: Boolean = true) {
            val intent = Intent(context, BridgeForegroundService::class.java).putExtra(EXTRA_MANUAL, manual)
            try {
                context.startForegroundService(intent)
            } catch (error: Exception) {
                // #154: rejected foreground-service start resets manuallyStopped to default-off state.
                manuallyStopped = true
                lastError = "系统限制了后台启动，请打开 App 后点击「启动本地桥」（${error.javaClass.simpleName}）"
                Log.w(TAG, "startForegroundService rejected: ${error.javaClass.simpleName}")
                Handler(Looper.getMainLooper()).post {
                    try {
                        Toast.makeText(context.applicationContext, lastError, Toast.LENGTH_LONG).show()
                    } catch (_: Throwable) { }
                }
            }
        }
    }
}
