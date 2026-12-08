// Keep SDKs and Gradle caches out of Metro's module map when building locally.
const { getDefaultConfig } = require("expo/metro-config");
const config = getDefaultConfig(__dirname);
const prior = config.resolver.blockList;
config.resolver.blockList = [
  ...(Array.isArray(prior) ? prior : prior ? [prior] : []),
  /[\\/]\.expo[\\/]pocket-build(?:[\\/]|$)/,
];
module.exports = config;
