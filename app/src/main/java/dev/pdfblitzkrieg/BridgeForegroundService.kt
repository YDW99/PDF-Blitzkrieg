package dev.pdfblitzkrieg

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import dev.pdfblitzkrieg.bridge.BridgeServer

class BridgeForegroundService : Service() {
    private var server: BridgeServer? = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "本地 PDF 桥", NotificationManager.IMPORTANCE_LOW))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            manuallyStopped = true
            stopSelf()
            return START_NOT_STICKY
        }
        if (server?.isRunning == true) return START_STICKY
        manuallyStopped = false
        lastError = null
        return try {
            OutputStore.cleanupOrphans(applicationContext)
            val tokens = TokenStore(this)
            val bridge = BridgeServer(
                BuildConfig.VERSION_NAME, tokens::token, OutputStore(applicationContext),
                visualTextAssets = applicationContext.assets,
                linkContext = applicationContext,
                temporaryDirectory = cacheDir,
            )
            bridge.start()
            server = bridge
            activeServer = bridge
            val notification = notification("运行中 · 127.0.0.1:${bridge.boundPort}")
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else startForeground(ID, notification)
            START_STICKY
        } catch (error: Throwable) {
            lastError = error.message ?: error.javaClass.simpleName
            server?.stop(); server = null; activeServer = null
            stopSelf()
            START_NOT_STICKY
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

    override fun onDestroy() {
        server?.stop()
        server = null
        activeServer = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_STOP = "dev.pdfblitzkrieg.action.STOP_BRIDGE"
        private const val CHANNEL = "local-bridge"
        private const val ID = 47001
        @Volatile var activeServer: BridgeServer? = null; private set
        @Volatile var lastError: String? = null; private set
        @Volatile var manuallyStopped: Boolean = false; private set
        val port: Int? get() = activeServer?.boundPort
        val running: Boolean get() = activeServer?.isRunning == true

        fun start(context: Context) {
            val intent = Intent(context, BridgeForegroundService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }
    }
}
