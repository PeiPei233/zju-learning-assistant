import { theme, type ThemeConfig } from 'antd';

export const controlMetrics = { height: 34, radius: 6, icon: 15 };
// Ant Design tooltip delays are specified in seconds.
export const TOOLTIP_DELAY = 0.4;
// Full-row actions need more time to distinguish browsing from intentional hover.
export const TOOLTIP_DELAY_LONG = 0.8;

const { fontSizeSM, fontSize, fontSizeLG, fontSizeXL, fontSizeHeading3 } = theme.getDesignToken();

export function createControlTheme(dark: boolean): { theme: ThemeConfig; css: string } {
  const colors = dark
    ? { field: '#292928', hover: '#333331', text: '#e4e4df', muted: '#a2a29c', selected: '#383835', focus: '#a7a79f', line: '#3b3b37', error: '#e8958e', primary: '#c5c5c0', canvas: '#191919' }
    : { field: '#efefec', hover: '#e7e7e2', text: '#292927', muted: '#64645e', selected: '#e2e2dc', focus: '#71716a', line: '#d7d7d0', error: '#b13e36', primary: '#454540', canvas: '#ffffff' };
  // Keep the dark CSS button fill distinct from the navigation rail.
  const selected = dark ? '#2b2b29' : colors.selected;
  const fieldTokens = {
    colorFillTertiary: colors.field, colorFillSecondary: colors.hover, colorBorder: 'transparent',
    hoverBg: colors.hover, activeBg: colors.field,
    hoverBorderColor: 'transparent', activeBorderColor: colors.focus,
    activeShadow: `0 0 0 1px ${colors.focus}`, paddingInline: 10,
  };
  return {
    css: `:root {
      --switch-checked-handle: ${colors.canvas};
      --status-error: ${colors.error};
      --field-bg: ${colors.field};
      --field-hover: ${colors.hover};
      --focus: ${colors.focus};
      --selected: ${selected};
      --control-height: ${controlMetrics.height}px;
      --control-radius: ${controlMetrics.radius}px;
      --control-icon-size: ${controlMetrics.icon}px;
      --font-size-sm: ${fontSizeSM}px;
      --font-size-base: ${fontSize}px;
      --font-size-lg: ${fontSizeLG}px;
      --font-size-xl: ${fontSizeXL}px;
      --font-size-2xl: ${fontSizeHeading3}px;
    }`,
    theme: {
      algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
      token: {
        colorPrimary: colors.primary, colorInfo: colors.primary, colorText: colors.text,
        colorTextSecondary: colors.muted, colorTextPlaceholder: colors.muted,
        colorBgContainer: colors.canvas, colorBorder: colors.line,
        colorFillTertiary: colors.field, colorFillSecondary: colors.hover,
        colorBgContainerDisabled: colors.field, controlItemBgActive: colors.selected,
        controlItemBgHover: colors.hover, controlItemBgActiveHover: colors.hover,
        controlOutline: colors.focus, controlOutlineWidth: 1,
        borderRadius: controlMetrics.radius,
        controlHeight: controlMetrics.height, controlHeightSM: 28,
        fontFamily: 'var(--font-controls)',
      },
      components: {
        Input: fieldTokens, InputNumber: fieldTokens, DatePicker: { ...fieldTokens, cellActiveWithRangeBg: colors.selected },
        Select: {
          ...fieldTokens, selectorBg: colors.field, activeOutlineColor: colors.focus,
          optionSelectedBg: colors.selected, optionActiveBg: colors.hover, optionSelectedColor: colors.text,
          optionSelectedFontWeight: 500, optionHeight: controlMetrics.height,
          multipleItemBg: colors.selected, multipleItemBorderColor: 'transparent'
        },
        Segmented: { trackBg: colors.field, itemSelectedBg: colors.selected, itemColor: colors.muted, itemSelectedColor: colors.text, itemHoverBg: colors.hover },
        Switch: {
          colorPrimary: colors.text, colorPrimaryHover: colors.primary,
          colorTextQuaternary: dark ? '#50504b' : '#c3c3bd', colorTextTertiary: dark ? '#60605a' : '#b3b3ad',
          handleBg: dark ? colors.text : colors.canvas, trackHeight: 20, trackMinWidth: 36, handleSize: 16, trackPadding: 2, handleShadow: 'none'
        },
        Checkbox: { colorWhite: colors.canvas, controlInteractiveSize: 16, borderRadiusSM: 4, colorBgContainer: colors.field },
        Button: {
          colorPrimary: colors.text, colorPrimaryHover: colors.text, colorPrimaryActive: colors.text, defaultBg: 'transparent', defaultColor: colors.text, defaultBorderColor: 'transparent',
          defaultHoverBorderColor: 'transparent', defaultActiveBorderColor: 'transparent', defaultHoverBg: colors.hover,
          defaultHoverColor: colors.text, defaultShadow: 'none', primaryColor: colors.canvas, primaryShadow: 'none'
        },
        Table: { headerBg: 'transparent', rowHoverBg: colors.hover, rowSelectedBg: colors.selected, borderColor: colors.line },
        Radio: { buttonPaddingInline: 10 },
      },
    },
  };
}
