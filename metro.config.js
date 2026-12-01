// metro.config.js
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// 🔧 FIX: allow importing .tflite as an asset. Without this, Metro
//         will refuse to bundle the model and `require(...)` will
//         resolve to `undefined`, which then surfaces as
//         `assets_models_mobilefacenet` (or similar) at runtime.
config.resolver.assetExts.push("tflite");

// 🔧 FIX (dev-only): print every asset we hand to the bundler so you
//         can confirm the tflite is actually being picked up. Grep
//         Metro's output for "mobilefacenet" after restart.
config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (moduleName.includes("mobilefacenet") && process.env.NODE_ENV !== "production") {
        // eslint-disable-next-line no-console
        console.log(`[metro] resolving model asset: ${moduleName} (${platform})`);
    }
    return context.resolveRequest(context, moduleName, platform);
};

// Belt-and-braces: make sure we don't accidentally exclude the asset
// directory. `blockList` is undefined by default, so leaving it as-is.
module.exports = config;