import { theme, type ThemeConfig } from 'antd';

export const controlMetrics = { height: 34, radius: 6, icon: 15 };
// Ant Design tooltip delays are specified in seconds.
export const TOOLTIP_DELAY = 0.4;
// Full-row actions need more time to distinguish browsing from intentional hover.
export const TOOLTIP_DELAY_LONG = 0.8;

const defaultTokens = theme.getDesignToken();
const defaultFontSize = defaultTokens.fontSize;

export function createControlTheme(dark: boolean, fontSize = defaultFontSize): { theme: ThemeConfig; css: string } {
  const { fontSizeSM, fontSizeLG, fontSizeXL, fontSizeHeading3 } = theme.getDesignToken({ token: { fontSize } });
  const fontScale = fontSize / defaultFontSize;
  const scaledPx = (value: number) => `${Math.round(value * fontScale * 100) / 100}px`;
  const colors = dark
    ? {
        field: '#292928', hover: '#333331', text: '#e4e4df', muted: '#a2a29c', selected: '#383835',
        focus: '#a7a79f', line: '#3b3b37', error: '#e8958e', primary: '#c5c5c0', canvas: '#191919',
        rowHover: '#242423', rowSelected: '#2c2c2a', rowSelectedHover: '#343431',
        choiceSelected: '#3b3b37', choiceSelectedHover: '#43433f',
      }
    : {
        field: '#efefec', hover: '#e7e7e2', text: '#292927', muted: '#64645e', selected: '#e2e2dc',
        focus: '#71716a', line: '#d7d7d0', error: '#b13e36', primary: '#454540', canvas: '#ffffff',
        rowHover: '#f5f5f1', rowSelected: '#ecece6', rowSelectedHover: '#e4e4dd',
        choiceSelected: '#dfdfd8', choiceSelectedHover: '#d6d6ce',
      };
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
      --hover: ${colors.rowHover};
      --canvas-row-selected: ${colors.rowSelected};
      --canvas-row-selected-hover: ${colors.rowSelectedHover};
      --choice-selected: ${colors.choiceSelected};
      --choice-selected-hover: ${colors.choiceSelectedHover};
      --focus: ${colors.focus};
      --selected: ${selected};
      --control-height: ${controlMetrics.height}px;
      --control-radius: ${controlMetrics.radius}px;
      --control-icon-size: ${scaledPx(controlMetrics.icon)};
      --font-scale: ${fontScale};
      --font-size-sm: ${fontSizeSM}px;
      --font-size-base: ${fontSize}px;
      --font-size-lg: ${fontSizeLG}px;
      --font-size-xl: ${fontSizeXL}px;
      --font-size-2xl: ${fontSizeHeading3}px;
      --font-size-caption: ${scaledPx(13)};
      --icon-size-2xs: ${scaledPx(10)};
      --icon-size-xs: ${scaledPx(11)};
      --icon-size-sm: ${scaledPx(12)};
      --icon-size-md: ${scaledPx(16)};
      --icon-size-lg: ${scaledPx(19)};
      --icon-size-xl: ${scaledPx(20)};
      --icon-size-2xl: ${scaledPx(21)};
      --icon-size-3xl: ${scaledPx(24)};
      --icon-size-4xl: ${scaledPx(28)};
    }`,
    theme: {
      algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
      token: {
        colorPrimary: colors.primary, colorInfo: colors.primary, colorText: colors.text,
        colorTextSecondary: colors.muted, colorTextPlaceholder: colors.muted,
        colorBgContainer: colors.canvas, colorBorder: colors.line,
        colorFillTertiary: colors.field, colorFillSecondary: colors.hover,
        colorBgContainerDisabled: colors.field, controlItemBgActive: colors.rowSelected,
        controlItemBgHover: colors.rowHover, controlItemBgActiveHover: colors.rowSelectedHover,
        controlOutline: colors.focus, controlOutlineWidth: 1,
        borderRadius: controlMetrics.radius,
        controlHeight: controlMetrics.height, controlHeightSM: 28,
        fontSize,
        fontFamily: 'var(--font-controls)',
      },
      components: {
        Input: fieldTokens, InputNumber: fieldTokens,
        DatePicker: {
          ...fieldTokens,
          colorBgElevated: colors.canvas, borderRadiusLG: 12,
          cellHoverBg: colors.rowHover, cellActiveWithRangeBg: colors.rowSelected,
          colorPrimary: colors.text, colorTextLightSolid: colors.canvas,
        },
        Select: {
          ...fieldTokens, selectorBg: colors.field, activeOutlineColor: colors.focus,
          optionSelectedBg: colors.rowSelected, optionActiveBg: colors.rowHover, optionSelectedColor: colors.text,
          optionSelectedFontWeight: 400, optionHeight: controlMetrics.height,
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
        Table: {
          headerBg: 'transparent', headerSortHoverBg: colors.rowHover, headerSortActiveBg: 'transparent',
          bodySortBg: 'transparent', headerSplitColor: 'transparent',
          rowHoverBg: colors.rowHover, rowSelectedBg: colors.rowSelected, rowSelectedHoverBg: colors.rowSelectedHover, borderColor: colors.line,
        },
        Radio: { buttonPaddingInline: 10 },
      },
    },
  };
}
