import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import { theme, useOpenapi } from 'vitepress-openapi/client'
import spec from '../../public/openapi.json'
import 'vitepress-openapi/dist/style.css'
import './custom.css'

export default {
  extends: DefaultTheme,
  async enhanceApp(ctx) {
    useOpenapi({ spec: spec as never })
    theme.enhanceApp(ctx)
  },
} satisfies Theme
