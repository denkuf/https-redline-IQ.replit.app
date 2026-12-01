import type { IndustryMode } from "@shared/schema";

export type ContractEvaluationSample = {
  name: string;
  industryMode: IndustryMode;
  contractType: string;
  text: string;
  expectedSourceSpan: string;
  riskTitle: string;
  expectedMissingClause?: string;
};

export const contractEvaluationSamples: ContractEvaluationSample[] = [
  {
    name: "residential lease",
    industryMode: "rent_lease",
    contractType: "lease",
    text: [
      "This Residential Lease is between Fictional Housing LLC and Alex Example.",
      "The term begins January 1, 2027 and ends December 31, 2027.",
      "Tenant must pay a security deposit equal to three months of rent.",
      "Tenant pays rent of $1,400 on the first day of each month.",
    ].join(" "),
    expectedSourceSpan: "Tenant must pay a security deposit equal to three months of rent.",
    riskTitle: "Security deposit amount",
  },
  {
    name: "employment agreement",
    industryMode: "employment",
    contractType: "employment",
    text: [
      "Fictional Northstar Studio hires Jordan Sample as a product designer.",
      "The annual salary is $82,000, paid in equal monthly installments.",
      "Employee assigns to Employer all inventions created during employment, including personal projects developed on the employee's own time.",
      "Either party may end employment with two weeks of written notice.",
    ].join(" "),
    expectedSourceSpan: "Employee assigns to Employer all inventions created during employment, including personal projects developed on the employee's own time.",
    riskTitle: "Broad invention assignment",
  },
  {
    name: "professional services agreement",
    industryMode: "freelance",
    contractType: "service",
    text: [
      "Fictional Cedar Design will create a four-page website for Example Bakery.",
      "The fixed project fee is $6,000, payable in two installments.",
      "Client shall pay invoices within 90 days after receipt and acceptance.",
      "The parties may terminate this agreement on 30 days' written notice.",
    ].join(" "),
    expectedSourceSpan: "Client shall pay invoices within 90 days after receipt and acceptance.",
    riskTitle: "Extended payment period",
  },
  {
    name: "software subscription",
    industryMode: "saas_subscription",
    contractType: "subscription",
    text: [
      "Fictional Papertrail provides account-management software to Example Workshop.",
      "The subscription costs $40 per month and renews for successive one-year terms.",
      "Customer must provide 90 days' written notice before renewal to avoid an automatic one-year renewal.",
      "Customer may export account data as a CSV file while the subscription is active.",
    ].join(" "),
    expectedSourceSpan: "Customer must provide 90 days' written notice before renewal to avoid an automatic one-year renewal.",
    riskTitle: "Long renewal notice",
  },
  {
    name: "services agreement missing confidentiality terms",
    industryMode: "freelance",
    contractType: "service",
    text: [
      "Fictional Cedar Design will create a four-page website for Example Bakery.",
      "The fixed project fee is $6,000, payable in two installments.",
      "Client shall pay invoices within 30 days after receipt.",
    ].join(" "),
    expectedSourceSpan: "Client shall pay invoices within 30 days after receipt.",
    riskTitle: "Missing confidentiality protections",
    expectedMissingClause: "Confidentiality protections",
  },
];
