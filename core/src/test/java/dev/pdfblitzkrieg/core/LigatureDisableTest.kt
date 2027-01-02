// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Regression for the report's `fi` ligature overprint: every PDF text paint must disable
 * common/contextual/discretionary/historical ligatures so per-glyph advances stay additive.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LigatureDisableTest {
    @Test fun pdfTextPaintsDisableCommonAndContextualLigatures() {
        val paint = newPdfTextPaint()
        val features = paint.fontFeatureSettings
        for (tag in listOf("liga", "clig", "dlig", "hlig")) {
            assertTrue("expected '$tag' 0 in fontFeatureSettings='$features'", features.contains("'$tag' 0"))
        }
        assertEquals(PDF_TEXT_NO_LIGATURES, features)
    }
}
