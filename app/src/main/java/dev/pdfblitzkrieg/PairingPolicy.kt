// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg

/**
 * Pure-JVM bridge token and deep-link pairing rules (no Android framework types so unit tests
 * exercise the exact security decisions without a device or Robolectric).
 */
fun isValidBridgeToken(token: String): Boolean {
    if (token.length !in 32..128) return false
    for (char in token) {
        val code = char.code
        val ok = code in 48..57 || code in 65..90 || code in 97..122 || char == '-' || char == '_'
        if (!ok) return false
    }
    return true
}

enum class PairingMode {
    /** Start bridge (or keep running) without touching the persisted token; only for a matching non-null token. */
    START_ONLY,
    /** Do not auto-start the bridge from a tokenless or invalid-token deep link; prompt manual start. */
    MANUAL_START_REQUIRED,
    /** Present a modal confirmation before replacing the persisted token. */
    CONFIRM_REQUIRED,
}

data class PairingDecision(
    val mode: PairingMode,
    val candidateToken: String?,
    val invalidTokenProvided: Boolean,
)

fun decideBridgePairing(currentToken: String, rawTokenParam: String?): PairingDecision = when {
    rawTokenParam == null -> PairingDecision(PairingMode.MANUAL_START_REQUIRED, null, false)
    !isValidBridgeToken(rawTokenParam) -> PairingDecision(PairingMode.MANUAL_START_REQUIRED, null, true)
    rawTokenParam == currentToken -> PairingDecision(PairingMode.START_ONLY, null, false)
    else -> PairingDecision(PairingMode.CONFIRM_REQUIRED, rawTokenParam, false)
}
