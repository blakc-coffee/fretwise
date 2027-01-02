import path from 'node:path';
import { Config } from '@remotion/cli/config';

// app/src components would otherwise pick up app/node_modules/react and bundle React twice.
Config.overrideWebpackConfig((config) => ({
  ...config,
  resolve: {
    ...config.resolve,
    alias: {
      ...(config.resolve?.alias as Record<string, string>),
      react: path.resolve(process.cwd(), 'node_modules/react'),
      remotion: path.resolve(process.cwd(), 'node_modules/remotion'),
    },
  },
}));
Config.setConcurrency(1);
