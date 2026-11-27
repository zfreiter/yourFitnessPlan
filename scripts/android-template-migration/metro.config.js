const path = require('node:path');
const {getDefaultConfig} = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const workspace = path.resolve(__dirname, '../..');
config.watchFolders = [...new Set([...config.watchFolders, workspace])];
const resolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const name = moduleName.startsWith('@/') ? path.join(workspace, moduleName.slice(2)) : moduleName;
  return (resolve || context.resolveRequest)(context, name, platform);
};
module.exports = config;
