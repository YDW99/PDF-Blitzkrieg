package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.ContractParser
import dev.pdfblitzkrieg.core.PageContentContract

object ContractValidator {
    val supportedVersions = listOf(1, 2, 3)
    fun validate(body: String): PageContentContract = ContractParser.parse(body)
}
