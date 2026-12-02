// Adjust AFK duration formatting without rewriting the existing enhancement module.
const fs = require("node:fs");
const path = require("node:path");
const extension = require.extensions[".js"];

require.extensions[".js"] = function loadWithAfkDurationPatch(module, filename) {
  if (path.basename(filename) !== "command-enhancements-preload.js") {
    return extension(module, filename);
  }

  let source = fs.readFileSync(filename, "utf8");
  const durationFunction = /function prettyDuration\(milliseconds\) \{[\s\S]*?\n\}/;
  if (!durationFunction.test(source)) {
    throw new Error("No se encontró prettyDuration en command-enhancements-preload.js");
  }

  source = source.replace(durationFunction, `function prettyDuration(milliseconds) {
  // Include one extra second so a newly-set AFK status starts at 1 second.
  const seconds = Math.max(1, Math.floor(Math.max(0, milliseconds) / 1000) + 1);
  if (seconds < 60) return \`hace \${seconds} \${seconds === 1 ? "segundo" : "segundos"}\`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return \`hace \${minutes} \${minutes === 1 ? "minuto" : "minutos"}\`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return \`hace \${hours} \${hours === 1 ? "hora" : "horas"}\`;
  const days = Math.floor(hours / 24);
  if (days < 31) return \`hace \${days} \${days === 1 ? "día" : "días"}\`;
  const months = Math.floor(days / 31);
  return \`hace \${months} \${months === 1 ? "mes" : "meses"}\`;
}`);

  module._compile(source, filename);
};
