// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

import android.content.Context
import android.util.Base64
import java.security.SecureRandom

class TokenStore(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences("bridge-security", Context.MODE_PRIVATE)

    fun token(): String = synchronized(LOCK) {
        val stored = preferences.getString(KEY, null)
        if (stored != null && isValidBridgeToken(stored)) return stored
        generateAndCommitLocked()
    }

    fun regenerate(): String = synchronized(LOCK) {
        generateAndCommitLocked()
    }

    fun adopt(token: String): String {
        require(isValidBridgeToken(token)) { "Invalid bridge token" }
        return synchronized(LOCK) {
            if (!preferences.edit().putString(KEY, token).commit()) {
                throw IllegalStateException("Failed to persist bridge token")
            }
            token
        }
    }

    private fun generateAndCommitLocked(): String {
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val generated = Base64.encodeToString(bytes, Base64.NO_WRAP or Base64.NO_PADDING or Base64.URL_SAFE)
        if (!preferences.edit().putString(KEY, generated).commit()) {
            throw IllegalStateException("Failed to persist bridge token")
        }
        return generated
    }

    companion object {
        fun isValidToken(token: String): Boolean = isValidBridgeToken(token)
        private const val KEY = "token"
        private val LOCK = Any()
    }
}
