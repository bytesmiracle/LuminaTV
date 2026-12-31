import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // 部分用例会重新加载整个模块，CI 或负载高时 5 秒不够
    testTimeout: 20_000,
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
});
