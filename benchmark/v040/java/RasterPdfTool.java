// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 YDW99

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import javax.imageio.ImageIO;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.pdmodel.interactive.action.PDActionURI;
import org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotation;
import org.apache.pdfbox.pdmodel.interactive.annotation.PDAnnotationLink;
import org.apache.pdfbox.pdmodel.interactive.annotation.PDBorderStyleDictionary;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.destination.PDPageFitWidthDestination;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;

/**
 * Desktop PDFBox 2.0.31 raster/semantic page packager and renderer for benchmark/v040.
 * Line protocol (all strings Base64-encoded to avoid escaping issues):
 *   PDF <b64(outPdf)>
 *   PAGE <wPt> <hPt> <b64(imageAbsPath or NONE)>
 *     RECT <xPt> <topFromTopPt> <wPt> <hPt> <rrggbb>
 *     LINK <xPt> <topFromTopPt> <wPt> <hPt> <b64(uri)>
 *     BOOKMARK <level> <yFromTopPt> <b64(title)>
 *   END
 */
public class RasterPdfTool {
    private static String b64d(String s) {
        return new String(Base64.getDecoder().decode(s), StandardCharsets.UTF_8);
    }

    private static class Pair {
        final int level;
        final PDOutlineItem item;
        Pair(int level, PDOutlineItem item) { this.level = level; this.item = item; }
    }

    private static void packOne(String specPath) throws Exception {
        List<String> lines = Files.readAllLines(Paths.get(specPath), StandardCharsets.UTF_8);
        if (lines.isEmpty()) throw new IllegalArgumentException("Empty spec " + specPath);
        String outPath = b64d(lines.get(0).trim().split(" ")[1]);
        List<List<String>> pageSpecs = new ArrayList<>();
        for (int i = 1; i < lines.size(); i++) {
            String line = lines.get(i).trim();
            if (line.isEmpty() || line.equals("END")) continue;
            if (line.startsWith("PAGE ")) {
                List<String> cur = new ArrayList<>();
                cur.add(line);
                pageSpecs.add(cur);
            } else if (!pageSpecs.isEmpty()) {
                pageSpecs.get(pageSpecs.size() - 1).add(line);
            }
        }
        PDDocument doc = new PDDocument();
        List<PDPage> pages = new ArrayList<>();
        List<List<String>> opsPerPage = new ArrayList<>();
        for (List<String> ps : pageSpecs) {
            String[] p = ps.get(0).split(" ");
            float w = Float.parseFloat(p[1]);
            float h = Float.parseFloat(p[2]);
            String imgToken = b64d(p[3]);
            PDPage page = new PDPage(new PDRectangle(w, h));
            doc.addPage(page);
            pages.add(page);
            List<String> ops = ps.subList(1, ps.size());
            opsPerPage.add(ops);

            try (PDPageContentStream cs = new PDPageContentStream(doc, page)) {
                for (String op : ops) {
                    if (!op.startsWith("RECT ")) continue;
                    String[] r = op.split(" ");
                    float rx = Float.parseFloat(r[1]), rtop = Float.parseFloat(r[2]);
                    float rw = Float.parseFloat(r[3]), rh = Float.parseFloat(r[4]);
                    String hex = r[5].replace("#", "");
                    int ri = Integer.parseInt(hex.substring(0, 2), 16);
                    int gi = Integer.parseInt(hex.substring(2, 4), 16);
                    int bi = Integer.parseInt(hex.substring(4, 6), 16);
                    cs.setNonStrokingColor(ri, gi, bi);
                    cs.addRect(rx, h - rtop - rh, rw, rh);
                    cs.fill();
                }
                if (!"NONE".equals(imgToken)) {
                    PDImageXObject img = PDImageXObject.createFromFile(imgToken, doc);
                    cs.drawImage(img, 0, 0, w, h);
                }
            }
            List<PDAnnotation> links = new ArrayList<>();
            for (String op : ops) {
                if (!op.startsWith("LINK ")) continue;
                String[] parts = op.split(" ");
                float lx = Float.parseFloat(parts[1]);
                float ltop = Float.parseFloat(parts[2]);
                float lw = Float.parseFloat(parts[3]);
                float lh = Float.parseFloat(parts[4]);
                if (lw <= 0.5f || lh <= 0.5f) continue;
                PDAnnotationLink link = new PDAnnotationLink();
                link.setPage(page);
                link.setRectangle(new PDRectangle(lx, h - ltop - lh, lw, lh));
                PDBorderStyleDictionary bs = new PDBorderStyleDictionary();
                bs.setWidth(0f);
                link.setBorderStyle(bs);
                PDActionURI act = new PDActionURI();
                act.setURI(b64d(parts[5]));
                link.setAction(act);
                links.add(link);
            }
            page.setAnnotations(links);
        }

        final PDDocumentOutline rootOutline = new PDDocumentOutline();
        final List<Pair> stack = new ArrayList<>();
        boolean anyOutline = false;
        for (int pi = 0; pi < pages.size(); pi++) {
            float h = pages.get(pi).getMediaBox().getHeight();
            for (String op : opsPerPage.get(pi)) {
                if (!op.startsWith("BOOKMARK ")) continue;
                String[] parts = op.split(" ");
                int level = Integer.parseInt(parts[1]);
                float yFromTop = Float.parseFloat(parts[2]);
                PDOutlineItem item = new PDOutlineItem();
                item.setTitle(b64d(parts[3]));
                PDPageFitWidthDestination dest = new PDPageFitWidthDestination();
                dest.setPage(pages.get(pi));
                dest.setTop(Math.max(0, Math.min(Math.round(h), Math.round(h - yFromTop))));
                item.setDestination(dest);
                while (!stack.isEmpty() && stack.get(stack.size() - 1).level >= level) {
                    stack.remove(stack.size() - 1);
                }
                if (stack.isEmpty()) rootOutline.addLast(item);
                else stack.get(stack.size() - 1).item.addLast(item);
                stack.add(new Pair(level, item));
                anyOutline = true;
            }
        }
        if (anyOutline) {
            doc.getDocumentCatalog().setDocumentOutline(rootOutline);
        }
        File out = new File(outPath);
        out.getParentFile().mkdirs();
        doc.save(out);
        doc.close();
        System.out.println("PACKED " + outPath + " pages=" + pageSpecs.size());
    }

    private static void renderOne(String pdfPath, String outDir, float dpi) throws Exception {
        PDDocument doc = PDDocument.load(new File(pdfPath));
        File dir = new File(outDir);
        dir.mkdirs();
        PDFRenderer renderer = new PDFRenderer(doc);
        float maxH = 0f;
        for (int i = 0; i < doc.getNumberOfPages(); i++) {
            float mh = doc.getPage(i).getMediaBox().getHeight();
            if (mh > maxH) maxH = mh;
            java.awt.image.BufferedImage img = renderer.renderImageWithDPI(i, dpi, ImageType.RGB);
            ImageIO.write(img, "png", new File(dir, "pdfbox-page-" + i + ".png"));
        }
        String text = new PDFTextStripper().getText(doc);
        Files.write(new File(dir, "pdfbox-text.txt").toPath(), text.getBytes(StandardCharsets.UTF_8));
        System.out.println("RENDERED " + pdfPath + " pages=" + doc.getNumberOfPages() + " maxMediaBoxHeightPt=" + maxH);
        doc.close();
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 2) {
            System.err.println("Usage: RasterPdfTool packJobs <listFile> | renderJobs <listFile>");
            System.exit(2);
        }
        if ("packJobs".equals(args[0])) {
            for (String line : Files.readAllLines(Paths.get(args[1]), StandardCharsets.UTF_8)) {
                if (!line.trim().isEmpty()) packOne(line.trim());
            }
        } else if ("renderJobs".equals(args[0])) {
            for (String line : Files.readAllLines(Paths.get(args[1]), StandardCharsets.UTF_8)) {
                if (line.trim().isEmpty()) continue;
                String[] parts = line.split(" ");
                renderOne(b64d(parts[0]), b64d(parts[1]), Float.parseFloat(parts[2]));
            }
        } else {
            throw new IllegalArgumentException("Unknown command " + args[0]);
        }
    }
}
