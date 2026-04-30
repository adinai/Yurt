/**
 * Cayu Metro Resolver
 *
 * Intercepts react/jsx-runtime imports to redirect to our custom
 * JSX runtime that adds data-cayu attributes for browser automation.
 *
 * Usage in metro.config.js:
 *   const { withCayuTagger } = require('./lib/cayu/metro-resolver');
 *   module.exports = withCayuTagger(config);
 */

const path = require('path');

/**
 * Wrap a Metro config to add Cayu element tagging.
 * Only applies to web platform (Expo Web).
 */
function withCayuTagger(config) {
  const originalResolveRequest = config.resolver?.resolveRequest;
  const cayuRuntimePath = path.resolve(__dirname, 'cayu-jsx-runtime.js');
  const cayuDevRuntimePath = path.resolve(__dirname, 'cayu-jsx-dev-runtime.js');

  config.resolver = {
    ...config.resolver,
    resolveRequest: (context, moduleName, platform) => {
      // Only intercept in web platform (for Expo Web browser automation)
      if (platform === 'web') {
        // Don't redirect if the import is FROM our own cayu files (avoid circular dependency)
        const originFile = context.originModulePath || '';
        const isFromCayu = originFile.includes('/lib/cayu/') || originFile.includes('cayu-jsx');

        if (!isFromCayu) {
          if (moduleName === 'react/jsx-runtime') {
            return {
              filePath: cayuRuntimePath,
              type: 'sourceFile',
            };
          }
          if (moduleName === 'react/jsx-dev-runtime') {
            return {
              filePath: cayuDevRuntimePath,
              type: 'sourceFile',
            };
          }
        }
      }

      // Fall back to original resolver or default context resolver
      if (originalResolveRequest) {
        return originalResolveRequest(context, moduleName, platform);
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  };

  return config;
}

module.exports = { withCayuTagger };
