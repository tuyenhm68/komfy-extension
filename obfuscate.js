const fs = require('fs');
const path = require('path');
let JavaScriptObfuscator;
try {
    JavaScriptObfuscator = require('javascript-obfuscator');
} catch (e) {
    console.warn('[Komfy Obfuscator] javascript-obfuscator is not installed. Code will remain un-obfuscated.');
    process.exit(0);
}

const TARGET_DIR = process.argv[2];
if (!TARGET_DIR || !fs.existsSync(TARGET_DIR)) {
    console.error('[Komfy Obfuscator] Target directory not specified or does not exist');
    process.exit(1);
}

function obfuscateDir(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (let entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            obfuscateDir(fullPath);
        } else if (entry.name.endsWith('.js')) {
            try {
                const code = fs.readFileSync(fullPath, 'utf8');
                // Remove BOM manually to avoid Unexpected Character '' errors
                const cleanCode = code.charCodeAt(0) === 0xFEFF ? code.slice(1) : code;
                
                const obfuscationResult = JavaScriptObfuscator.obfuscate(cleanCode, {
                    compact: true,
                    controlFlowFlattening: false,
                    deadCodeInjection: false,
                    stringArray: false,
                    transformObjectKeys: true,
                    identifierNamesGenerator: 'hexadecimal',
                    renameGlobals: false,
                    unicodeEscapeSequence: false,
                    disableConsoleOutput: false
                });
                
                fs.writeFileSync(fullPath, obfuscationResult.getObfuscatedCode(), 'utf8');
                console.log(`  -> Protected: ${entry.name}`);
            } catch (err) {
                console.error(`  -> Parse Error on ${entry.name}:`, err.message);
            }
        }
    }
}

console.log(`[Komfy Obfuscator] Hardening Javascript files in staging folder...`);
obfuscateDir(TARGET_DIR);
