package dev.pdfblitzkrieg.benchmark;

import org.apache.pdfbox.pdmodel.PDDocument;
import java.io.File;
import java.io.FileInputStream;

public final class PdfInspect {
    public static void main(String[] args) throws Exception {
        if (args.length != 1) throw new IllegalArgumentException("PDF path required");
        File file = new File(args[0]);
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] header = input.readNBytes(5);
            if (!"%PDF-".equals(new String(header))) throw new AssertionError("Missing PDF header");
        }
        try (PDDocument document = PDDocument.load(file)) {
            if (document.getNumberOfPages() < 1) throw new AssertionError("No pages");
            if (document.getDocument().getTrailer() == null) throw new AssertionError("No trailer");
            System.out.printf("PDF_OK pages=%d bytes=%d version=%.1f xref=%s%n", document.getNumberOfPages(), file.length(), document.getVersion(), document.getDocument().getXrefTable() != null);
        }
    }
}
