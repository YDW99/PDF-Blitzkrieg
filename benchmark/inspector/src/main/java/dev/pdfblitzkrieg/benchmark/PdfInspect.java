// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99
package dev.pdfblitzkrieg.benchmark;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.apache.pdfbox.cos.COSDictionary;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.cos.COSObjectKey;
import org.apache.pdfbox.pdmodel.PDDocument;

/** Independent host-side PDFBox readback for files produced on Android or desktop Chromium. */
public final class PdfInspect {
    private PdfInspect() { }

    public static void main(String[] args) {
        Path file = null;
        try {
            if (args.length < 1 || args.length > 2) {
                throw new IllegalArgumentException("Usage: PdfInspect <pdf> [expected-pages]");
            }
            file = new File(args[0]).toPath();
            Integer expected = args.length == 2 ? Integer.valueOf(Integer.parseInt(args[1])) : null;
            if (expected != null && expected <= 0) {
                throw new IllegalArgumentException("expected-pages must be a positive integer");
            }
            Result result = inspect(file, expected);
            System.out.println(result.toJson());
            if (!result.valid) System.exit(1);
        } catch (Throwable error) {
            String message = error.getMessage() != null ? error.getMessage() : error.getClass().getSimpleName();
            System.out.println("{\"valid\":false,\"file\":" + quote(file == null ? "" : file.toAbsolutePath().toString())
                    + ",\"error\":" + quote(message) + "}");
            System.exit(1);
        }
    }

    private static Result inspect(Path path, Integer expected) throws IOException {
        if (!Files.isRegularFile(path)) throw new IllegalArgumentException("PDF file does not exist");
        long size = Files.size(path);
        if (size < 32) throw new IllegalStateException("File too small to be a PDF");

        byte[] tail;
        int tailLength = (int) Math.min(size, 65_536L);
        try (RandomAccessFile raf = new RandomAccessFile(path.toFile(), "r")) {
            byte[] header = new byte[8];
            raf.readFully(header);
            if (!(header[0] == '%' && header[1] == 'P' && header[2] == 'D' && header[3] == 'F' && header[4] == '-')) {
                throw new IllegalStateException("Missing %PDF- header");
            }
            tail = new byte[tailLength];
            raf.seek(size - tailLength);
            raf.readFully(tail);

            String tailText = new String(tail, StandardCharsets.ISO_8859_1);
            int startxrefIndex = tailText.lastIndexOf("startxref");
            if (startxrefIndex < 0) throw new IllegalStateException("Missing startxref in PDF tail");
            String after = tailText.substring(startxrefIndex + "startxref".length()).trim();
            String firstToken = after.split("\\s+", 2)[0];
            long xrefOffset;
            try { xrefOffset = Long.parseLong(firstToken); }
            catch (NumberFormatException e) { throw new IllegalStateException("Invalid startxref offset: " + firstToken); }
            if (xrefOffset <= 0 || xrefOffset >= size) {
                throw new IllegalStateException("startxref offset out of range: " + xrefOffset);
            }

            // Original xref must point to either a classic xref table or an xref stream object.
            raf.seek(xrefOffset);
            byte[] atXref = new byte[(int) Math.min(256, size - xrefOffset)];
            raf.readFully(atXref);
            String xrefHead = new String(atXref, StandardCharsets.ISO_8859_1);
            boolean xrefTargetValid = xrefHead.startsWith("xref")
                    || (xrefHead.matches("^\\d+\\s+\\d+\\s+obj[\\s\\S]*") && xrefHead.contains("/XRef"));
            boolean eofMarker = tailText.contains("%%EOF");
            if (!xrefTargetValid || !eofMarker) {
                return new Result(false, path, size, 0, false, false, "Invalid original startxref target or EOF marker", null);
            }

            boolean trailer = false;
            boolean xref = false;
            int pages = 0;
            try (PDDocument document = PDDocument.load(path.toFile())) {
                pages = document.getNumberOfPages();
                COSDictionary trailerDict = document.getDocument().getTrailer();
                trailer = trailerDict != null && trailerDict.getItem(COSName.ROOT) != null;
                Map<COSObjectKey, Long> table = document.getDocument().getXrefTable();
                xref = table != null && !table.isEmpty() && table.values().stream().anyMatch(v -> v != null && v >= 0);
                if (pages <= 0) throw new IllegalStateException("PDF has zero pages");
                for (int i = 0; i < pages; i++) {
                    if (document.getPage(i).getCOSObject() == null) {
                        throw new IllegalStateException("Page object failed to resolve at index " + i);
                    }
                }
            }
            if (!xref || !trailer) {
                return new Result(false, path, size, pages, xref, trailer, "PDFBox structure missing xref entries or trailer Root", null);
            }
            if (expected != null && pages != expected.intValue()) {
                return new Result(false, path, size, pages, true, true,
                        "Expected " + expected + " pages, got " + pages, null);
            }
            String impl = PDDocument.class.getPackage().getImplementationVersion();
            return new Result(true, path, size, pages, xref, trailer, null, impl);
        }
    }

    private static String quote(String value) {
        StringBuilder out = new StringBuilder(value.length() + 2).append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\': out.append("\\\\"); break;
                case '"': out.append("\\\""); break;
                case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                default:
                    if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
            }
        }
        return out.append('"').toString();
    }

    private static final class Result {
        final boolean valid;
        final Path file;
        final long sizeBytes;
        final int pages;
        final boolean xref;
        final boolean trailer;
        final String error;
        final String parserVersion;

        Result(boolean valid, Path file, long sizeBytes, int pages, boolean xref, boolean trailer,
               String error, String parserVersion) {
            this.valid = valid;
            this.file = file;
            this.sizeBytes = sizeBytes;
            this.pages = pages;
            this.xref = xref;
            this.trailer = trailer;
            this.error = error;
            this.parserVersion = parserVersion;
        }

        String toJson() {
            String impl = parserVersion != null ? parserVersion
                    : String.valueOf(PDDocument.class.getPackage().getImplementationVersion());
            StringBuilder json = new StringBuilder()
                    .append("{\"valid\":").append(valid)
                    .append(",\"file\":").append(quote(file.toAbsolutePath().toString()))
                    .append(",\"pages\":").append(pages)
                    .append(",\"sizeBytes\":").append(sizeBytes)
                    .append(",\"xref\":").append(xref)
                    .append(",\"trailer\":").append(trailer)
                    .append(",\"parser\":").append(quote("Apache PDFBox " + impl));
            if (error != null) json.append(",\"error\":").append(quote(error));
            return json.append('}').toString();
        }
    }
}
