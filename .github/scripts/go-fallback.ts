/** Called only after the runner proves all ordinary free candidates unavailable. */
import { requireGoModel } from "./go-models";
import { selectVariant } from "./pick-free-model";

try {
  const override = process.env.OPENCODE_MODEL?.trim();
  const effort = process.env.OPENCODE_VARIANT?.trim();
  const rawLines = Number(process.env.OPENCODE_DIFF_LINES ?? "0");
  const entry = await requireGoModel(
    process.env.OPENCODE_API_KEY?.trim(),
    override?.startsWith("opencode-go/") ? override : undefined,
    effort,
  );
  const variant = selectVariant(
    entry.capabilities?.reasoning?.effort,
    Number.isFinite(rawLines) ? rawLines : 0,
    effort,
  );
  process.stdout.write(
    `opencode-go/${entry.id}${variant ? `#${variant}` : ""}\n`,
  );
} catch {
  console.error(
    "::error::Go fallback requires active Go access and an eligible included model",
  );
  process.exit(1);
}
