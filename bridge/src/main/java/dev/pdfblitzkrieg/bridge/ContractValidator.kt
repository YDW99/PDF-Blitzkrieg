package dev.pdfblitzkrieg.bridge

import dev.pdfblitzkrieg.core.ContractParser
import dev.pdfblitzkrieg.core.PageContentContract

object ContractValidator {
    val supportedVersions: List<Int> = ContractParser.SUPPORTED_VERSIONS.toList().sorted()
    fun validate(body: String): PageContentContract = ContractParser.parse(body)
}
