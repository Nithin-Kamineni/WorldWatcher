import { createTheme, type PaletteMode, type Theme } from '@mui/material/styles';
import { UI_SCALE, su } from './uiScale';
import { BRAND_AMBER, BRAND_AMBER_DEEP, BRAND_AMBER_LIGHT, BRAND_SLATE } from './brandColors';
import { atlasTokens, editorTokens } from './editorTokens';

/** The values live in brandColors.ts, which imports nothing, so that code in the eager entry
 * chunk can have a brand colour without dragging MUI's styles runtime in with it. The names
 * are kept short here because the palette below and the component overrides read better that
 * way; brandColors.ts carries the reasoning for each shade. */
const amber = BRAND_AMBER;
const amberLight = BRAND_AMBER_LIGHT;
const amberDeep = BRAND_AMBER_DEEP;
const slate = BRAND_SLATE;

/** The brand colour when it is being used as a FOREGROUND - icon or text - rather than as a
 * fill with contrastText over it.
 *
 * Dark mode's amberLight is already legible on the dark surfaces; light mode's amber is not,
 * which is how the Play toolbar ended up drawing the ACTIVE layout glyph - the one thing the
 * button exists to communicate - at 2.5:1 while every inactive one sat at 21:1 (checklist
 * I-U5). Anything painting primary onto a surface should go through this. */
export function primaryForeground(theme: Theme): string {
  return theme.palette.mode === 'dark' ? theme.palette.primary.main : theme.palette.primary.dark;
}

export function getTheme(mode: PaletteMode): Theme {
  const isDark = mode === 'dark';

  // THE keyboard focus ring (checklist U6b). One colour, one width, keyed off :focus-visible
  // (MUI's .Mui-focusVisible for ButtonBase) so it appears for Tab and never for a mouse click.
  // The deep/light amber pair is the same one primaryForeground picks: on this app's surfaces it
  // is 5.2-5.9:1 against the light surfaces and 7.7-8.5:1 against the dark ones (measured), over the 3:1 a
  // focus indicator needs. Not put through `su` - a 2px ring is a hairline, not chrome size.
  const focusRingColor = isDark ? amberLight : amberDeep;
  const focusRing = { outline: `2px solid ${focusRingColor}`, outlineOffset: 2 };
  // Full-bleed rows (menu items, list rows, tabs) sit flush inside scroll containers that clip
  // anything drawn outside them, so their ring is drawn inside the edge instead.
  const insetFocusRing = { '&.Mui-focusVisible': { outline: `2px solid ${focusRingColor}`, outlineOffset: -2 } };

  return createTheme({
    palette: {
      mode,
      primary: {
        main: isDark ? amberLight : amber,
        // Stated rather than derived in light mode - see amberDeep and primaryForeground.
        ...(isDark ? {} : { dark: amberDeep }),
        contrastText: '#1a1720',
      },
      secondary: {
        main: slate,
      },
      background: isDark
        ? { default: '#17151d', paper: '#211e29' }
        : { default: '#f6f1e7', paper: '#ffffff' },
      // Plan/11 UI0 (D4 a): the editor's chrome / glass surfaces and the Atlas desk, as tokens
      // rather than literals in whichever component drew them (theme/editorTokens.ts).
      editor: editorTokens(mode),
      atlas: atlasTokens(mode),
    },
    // THE corner radius, and the unit every `sx={{ borderRadius: n }}` multiplies. Kept small
    // and deliberately NOT put through `su`: the app's panels mostly say 2-4, which at the old
    // su(14) base came out at 17-34px - pill-shaped windows. At 2px those are 4-8px, the
    // squared-off look of a tool rather than a toy. A radius is not chrome size, so it does not
    // shrink with UI_SCALE either (a 0.6 scale would turn 2px into a blurry 1.2px).
    shape: {
      borderRadius: 2,
    },
    // Every `sx` spacing prop in the app multiplies this, so one number moves all of them.
    spacing: 8 * UI_SCALE,
    typography: {
      fontFamily: '"Segoe UI", Roboto, system-ui, sans-serif',
      h1: { fontWeight: 700 },
      h2: { fontWeight: 700 },
      h3: { fontWeight: 700 },
      h4: { fontWeight: 600 },
      h5: { fontWeight: 600 },
      h6: { fontWeight: 600 },
    },
    components: {
      // --- density overrides -------------------------------------------------------------
      // MUI hardcodes these paddings and min-heights in px, so they are the one part of the
      // design system the root-font-size scale cannot reach (see theme/uiScale.ts). Each
      // value below is MUI's own default put through `su`, nothing more - this is a scale,
      // not a redesign. Components whose sizing is already rem or theme.spacing based are
      // deliberately absent; they scale on their own.
      MuiIconButton: {
        styleOverrides: {
          sizeSmall: { padding: su(5) },
          sizeMedium: { padding: su(8) },
          sizeLarge: { padding: su(12) },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: { paddingTop: su(8), paddingBottom: su(8), paddingLeft: su(16), paddingRight: su(16), ...insetFocusRing },
        },
      },
      MuiListItem: {
        styleOverrides: {
          root: { paddingTop: su(8), paddingBottom: su(8) },
        },
      },
      MuiListItemIcon: {
        styleOverrides: {
          root: { minWidth: su(56) },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: { minHeight: su(48), paddingTop: su(6), paddingBottom: su(6), ...insetFocusRing },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { padding: su(16) },
          sizeSmall: { padding: `${su(6)}px ${su(16)}px` },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { height: su(32) },
          sizeSmall: { height: su(24) },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: { minHeight: su(48), padding: `${su(12)}px ${su(16)}px`, ...insetFocusRing },
        },
      },
      MuiToolbar: {
        styleOverrides: {
          dense: { minHeight: su(48) },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: { borderRadius: 4 },
          // `inputSizeSmall` is not a slot in MUI v9's OutlinedInput classes, so the small
          // variant is reached through its class from the input slot instead.
          input: {
            padding: `${su(16.5)}px ${su(14)}px`,
            '&.MuiInputBase-inputSizeSmall': { padding: `${su(8.5)}px ${su(14)}px` },
          },
        },
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: { padding: `${su(16)}px ${su(24)}px` },
        },
      },
      MuiDialogContent: {
        styleOverrides: {
          root: { padding: `${su(20)}px ${su(24)}px` },
        },
      },
      MuiDialogActions: {
        styleOverrides: {
          root: { padding: su(8) },
        },
      },
      MuiCardContent: {
        styleOverrides: {
          root: { padding: su(16), '&:last-child': { paddingBottom: su(24) } },
        },
      },
      MuiAccordionSummary: {
        styleOverrides: {
          root: { minHeight: su(48), paddingLeft: su(16), paddingRight: su(16) },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          option: { minHeight: su(48), paddingTop: su(6), paddingBottom: su(6) },
        },
      },
      // --- end density overrides ---------------------------------------------------------
      MuiCssBaseline: {
        styleOverrides: {
          '*': {
            scrollbarWidth: 'thin',
            scrollbarColor: `${isDark ? '#625c6d' : '#8a8378'} transparent`,
          },
          '*::-webkit-scrollbar': { width: su(8), height: su(8) },
          '*::-webkit-scrollbar-track': { background: 'transparent' },
          '*::-webkit-scrollbar-thumb': {
            backgroundColor: isDark ? '#625c6d99' : '#8a837899',
            borderRadius: 999,
            border: '2px solid transparent',
            backgroundClip: 'padding-box',
          },
          '*::-webkit-scrollbar-thumb:hover': { backgroundColor: isDark ? '#81798e' : '#6f685f' },
          '*::-webkit-scrollbar-corner': { background: 'transparent' },
          // Native focusables that are not MUI buttons (plain <a>, <button>, a tabIndex=0 Box).
          // Excluded: text entry, where :focus-visible also matches on click and the field's own
          // focused border is the indicator; tabIndex=-1, which is how MUI marks containers it
          // focuses programmatically (dialog, menu list); and ButtonBase, handled below.
          ':focus-visible:not(input):not(textarea):not(select):not([contenteditable="true"]):not([tabindex="-1"]):not(.MuiButtonBase-root)':
            focusRing,
        },
      },
      MuiButtonBase: {
        styleOverrides: {
          root: { '&.Mui-focusVisible': focusRing },
        },
      },
      // Surfaces that take the bare theme radius get a little more than the 2px base, so a
      // menu, popover or input does not look sharper than the cards around it.
      MuiPaper: {
        styleOverrides: {
          rounded: { borderRadius: 4 },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: { borderRadius: 6 },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            transition: 'transform 160ms ease, box-shadow 160ms ease',
          },
        },
      },
      MuiCardActionArea: {
        styleOverrides: {
          root: {
            '&:hover': {
              transform: 'translateY(-4px)',
            },
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: 4,
            textTransform: 'none',
            fontWeight: 600,
          },
          // MUI's own per-size paddings, scaled - see the density block above.
          sizeSmall: { padding: `${su(4)}px ${su(10)}px` },
          sizeMedium: { padding: `${su(6)}px ${su(16)}px` },
          sizeLarge: { padding: `${su(8)}px ${su(22)}px` },
        },
        // A text or outlined primary button paints the brand amber as a LABEL, which in light
        // mode sat at 2.7:1 - well under the 4.5:1 text minimum (checklist I-U5). Deepen just
        // the label; contained buttons are untouched, since there the amber is the fill with
        // contrastText over it, and the outline keeps the lighter amber on purpose.
        //
        // A `variants` entry rather than the classic textPrimary/outlinedPrimary style slots:
        // MUI v9 emits `MuiButton-text MuiButton-colorPrimary` as two separate classes and no
        // longer has the composite class those slots key off, so they silently do nothing.
        variants: isDark
          ? []
          : [
              { props: { variant: 'text' as const, color: 'primary' as const }, style: { color: amberDeep } },
              { props: { variant: 'outlined' as const, color: 'primary' as const }, style: { color: amberDeep } },
            ],
      },
      MuiSelect: {
        defaultProps: {
          // Keep menus anchored inside their dialog/popover. Portaled menus can
          // appear under the pointer between mouse-down and mouse-up, which made
          // every other click select an item immediately instead of opening.
          MenuProps: { disablePortal: true },
        },
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            backgroundImage: 'none',
          },
        },
      },
    },
  });
}
