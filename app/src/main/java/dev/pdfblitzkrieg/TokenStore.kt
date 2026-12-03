package dev.pdfblitzkrieg

import android.content.Context
import android.util.Base64
import java.security.SecureRandom

class TokenStore(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences("bridge-security", Context.MODE_PRIVATE)

    @Synchronized fun token(): String {
        preferences.getString(KEY, null)?.let { return it }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val generated = Base64.encodeToString(bytes, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)
        preferences.edit().putString(KEY, generated).apply()
        return generated
    }

    @Synchronized fun regenerate(): String {
        preferences.edit().remove(KEY).apply()
        return token()
    }

    @Synchronized fun adopt(token: String): String {
        require(token.length in 32..128 && token.all { it.isLetterOrDigit() || it in "-_" }) { "Invalid bridge token" }
        preferences.edit().putString(KEY, token).commit()
        return token
    }

    private companion object { const val KEY = "token" }
}
