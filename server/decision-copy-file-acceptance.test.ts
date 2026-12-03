import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { parseFile } from "./fileParser";
import { generateFinalRedlineDocx } from "./export";

const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const xmlEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;

async function makeRepresentativeAgreement(): Promise<Buffer> {
  const packageFile = new JSZip();
  packageFile.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  packageFile.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`);
  packageFile.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        ${paragraph("FICTIONAL SUPPORT AGREEMENT")}
        ${paragraph("1. Support response")}
        ${paragraph("Provider will acknowledge urgent requests within two business days.")}
        ${paragraph("2. Renewal")}
        ${paragraph("Customer may cancel after 90 days written notice.")}
        ${paragraph("3. Service schedule")}
        <w:tbl>
          <w:tr>${cell("Priority")}${cell("Response deadline")}</w:tr>
          <w:tr>${cell("Urgent")}${cell("Four business hours")}</w:tr>
          <w:tr>${cell("Escalation contact")}${cell("Operations desk")}</w:tr>
        </w:tbl>
        ${paragraph("4. Signatures")}
        ${paragraph("Customer signature: ____________________")}
        ${paragraph("Provider signature: ____________________")}
      </w:body>
    </w:document>`);
  return packageFile.generateAsync({ type: "nodebuffer" });
}

test("uploaded DOCX clause, table, numbering, and signature text retain order in a clean decision copy", async () => {
  const uploadedFile = await makeRepresentativeAgreement();
  const extractedText = await parseFile(uploadedFile, docxMime, "fictional-support-agreement.docx");
  const acceptedSource = "Provider will acknowledge urgent requests within two business days.";
  const rejectedSource = "Customer may cancel after 90 days written notice.";
  assert.ok(extractedText.includes(acceptedSource));
  assert.ok(extractedText.includes(rejectedSource));

  const redlines = [
    {
      id: 1,
      originalText: acceptedSource,
      replacementText: "Provider will acknowledge urgent requests within four business hours.",
      reason: "Clarifies the response deadline.",
      start: extractedText.indexOf(acceptedSource),
      end: extractedText.indexOf(acceptedSource) + acceptedSource.length,
    },
    {
      id: 2,
      originalText: rejectedSource,
      replacementText: "Customer may cancel with 30 days written notice.",
      reason: "Shortens the notice period.",
      start: extractedText.indexOf(rejectedSource),
      end: extractedText.indexOf(rejectedSource) + rejectedSource.length,
    },
  ];
  const exported = await generateFinalRedlineDocx(
    extractedText,
    redlines,
    { "1": "accepted", "2": "rejected" },
    "Fictional Support Agreement",
  );
  const zip = await JSZip.loadAsync(exported);
  const document = await zip.file("word/document.xml")!.async("string");
  const orderedContent = [
    "FICTIONAL SUPPORT AGREEMENT",
    "1. Support response",
    redlines[0].replacementText,
    "2. Renewal",
    rejectedSource,
    "3. Service schedule",
    "Priority",
    "Response deadline",
    "Urgent",
    "Four business hours",
    "Escalation contact",
    "Operations desk",
    "4. Signatures",
    "Customer signature:",
    "Provider signature:",
  ];
  let previousIndex = -1;
  for (const text of orderedContent) {
    const index = document.indexOf(text);
    assert.ok(index > previousIndex, `expected ${JSON.stringify(text)} after the previous document content`);
    previousIndex = index;
  }
  assert.ok(!document.includes(acceptedSource), "the accepted source wording must be replaced");
  assert.ok(!document.includes(redlines[1].replacementText), "the rejected proposal must stay out of the file");
  assert.ok(document.includes("Original fonts, tables, page layout, signatures, and scanned images are not preserved."));
  assert.ok(!document.includes("<w:ins") && !document.includes("<w:del"), "a decision copy must be a clean Word document");
});
