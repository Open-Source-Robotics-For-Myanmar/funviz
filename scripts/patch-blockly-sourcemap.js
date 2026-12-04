const fs = require("fs");
const path = require("path");

const compressedBuild = path.join(__dirname, "..", "node_modules", "blockly", "blockly_compressed.js");
const sourceMapReference = /\r?\n?\/\/# sourceMappingURL=blockly_compressed\.js\.map\s*$/;

if (!fs.existsSync(compressedBuild)) {
  console.warn("Blockly source-map workaround skipped: blockly_compressed.js was not found.");
  process.exit(0);
}

const contents = fs.readFileSync(compressedBuild, "utf8");
if (sourceMapReference.test(contents)) {
  fs.writeFileSync(compressedBuild, contents.replace(sourceMapReference, "\n"), "utf8");
}
