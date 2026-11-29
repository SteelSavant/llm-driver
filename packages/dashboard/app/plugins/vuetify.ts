import { createVuetify } from 'vuetify';
import * as components from 'vuetify/components';
import * as directives from 'vuetify/directives';
import '@mdi/font/css/materialdesignicons.css';
import 'vuetify/styles';
import { CONSOLE_COLORS } from '../theme/tokens';

export default defineNuxtPlugin((nuxtApp) => {
  const vuetify = createVuetify({
    components,
    directives,
    theme: {
      defaultTheme: 'dark',
      themes: {
        dark: {
          dark: true,
          colors: {
            background: CONSOLE_COLORS.ground,
            surface: CONSOLE_COLORS.panel,
            'surface-variant': CONSOLE_COLORS.inset,
            'on-background': CONSOLE_COLORS.ink,
            'on-surface': CONSOLE_COLORS.ink,
            primary: CONSOLE_COLORS.accent,
            'on-primary': CONSOLE_COLORS.onAccent,
            warning: CONSOLE_COLORS.amber,
            info: CONSOLE_COLORS.ice,
            error: CONSOLE_COLORS.fault,
            success: CONSOLE_COLORS.add,
            'diff-add': CONSOLE_COLORS.add,
            'diff-del': CONSOLE_COLORS.del,
            'line-strong': CONSOLE_COLORS.lineStrong,
            'text-mid': CONSOLE_COLORS.mid,
          },
          variables: {
            'border-color': CONSOLE_COLORS.line,
            'border-opacity': 1,
          },
        },
      },
    },
    defaults: {
      global: { rounded: 0, elevation: 0, ripple: false },
      VBtn: { variant: 'flat', height: 44 },
      VCard: { border: true, flat: true },
      VTabs: { sliderColor: 'primary' },
      VTextField: { variant: 'outlined', density: 'comfortable' },
      VSelect: { variant: 'outlined', density: 'comfortable' },
      VDataTable: { density: 'comfortable' },
    },
  });

  nuxtApp.vueApp.use(vuetify);
});
