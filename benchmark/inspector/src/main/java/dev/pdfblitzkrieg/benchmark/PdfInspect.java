package dev.pdfblitzkrieg.benchmark;

import java.io.File;
import java.nio.file.Files;
import org.apache.pdfbox.pdmodel.PDDocument;

/** Independent host-side PDFBox readback for files produced on Android. */
public final class PdfInspect {
    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("Usage: PdfInspect <pdf> <expected-pages>");
        File file = new File(args[0]);
        int expected = Integer.parseInt(args[1]);
        byte[] bytes = Files.readAllBytes(file.toPath());
        if (bytes.length < 8 || bytes[0] != '%' || bytes[1] != 'P' || bytes[2] != 'D' || bytes[3] != 'F') {
            throw new IllegalStateException("Missing PDF header");
        }
        try (PDDocument document = PDDocument.load(file)) {
            int pages = document.getNumberOfPages();
            if (pages != expected) throw new IllegalStateException("Expected " + expected + " pages, got " + pages);
            if (document.getDocument().getTrailer() == null) throw new IllegalStateException("Missing trailer");
            if (document.getDocument().getXrefTable() == null) throw new IllegalStateException("Missing xref table");
            System.out.printf("{\"file\":\"%s\",\"pages\":%d,\"sizeBytes\":%d,\"xref\":true,\"trailer\":true,\"parser\":\"Apache PDFBox 2.0.31\"}%n",
                    file.getAbsolutePath().replace("\"", "\\\""), pages, bytes.length);
        }
    }
}
