// npm run build starts from an empty dist/: nothing an older build left there (the instruction bundle of the earlier
// versions) is published
import fs from "node:fs";
fs.rmSync(new URL("../dist", import.meta.url), { recursive: true, force: true });
