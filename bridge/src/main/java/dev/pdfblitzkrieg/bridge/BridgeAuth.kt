// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.bridge

import fi.iki.elonen.NanoHTTPD
import java.security.MessageDigest

class BridgeAuth(private val tokenProvider: () -> String) {
    fun isAuthorized(session: NanoHTTPD.IHTTPSession): Boolean {
        val supplied = session.headers.entries.firstOrNull { it.key.equals(HEADER, ignoreCase = true) }?.value
            ?: return false
        val expected = tokenProvider()
        if (supplied.isEmpty() || expected.isEmpty()) return false
        return MessageDigest.isEqual(
            supplied.toByteArray(Charsets.UTF_8),
            expected.toByteArray(Charsets.UTF_8),
        )
    }

    companion object { const val HEADER = "X-Blitzkrieg-Token" }
}
