"use client";

import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";

/** The browser's own "Save as PDF": the report page is laid out for A4. */
export function PrintButton() {
  return (
    <Button variant="primary" onClick={() => window.print()}>
      <FileDown aria-hidden />
      Download PDF
    </Button>
  );
}
