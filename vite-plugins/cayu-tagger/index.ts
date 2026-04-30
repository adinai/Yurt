/**
 * Cayu Element Tagger - Vite Plugin
 *
 * Intercepts React JSX runtime to add data-cayu attributes to DOM elements.
 * This enables reliable element selection for browser automation.
 *
 * Usage in vite.config.ts:
 *   import { cayuTagger } from './vite-plugins/cayu-tagger'
 *   plugins: [cayuTagger(), react(), ...]
 */

import type { Plugin } from 'vite'

// JSX runtime code that will be injected
// This wraps React's jsx/jsxs functions to add data-cayu attributes
const jsxRuntimeCode = `
import * as ReactJSXRuntime from 'react/jsx-runtime';

const _jsx = ReactJSXRuntime.jsx;
const _jsxs = ReactJSXRuntime.jsxs;
export const Fragment = ReactJSXRuntime.Fragment;

// Get component display name
function getComponentName(type) {
  if (typeof type === 'string') return type;
  if (typeof type === 'function') return type.displayName || type.name || 'Component';
  if (typeof type === 'object' && type !== null) {
    return type.displayName || type.render?.displayName || type.render?.name || 'Component';
  }
  return 'Unknown';
}

// Slugify text for use in selector
function slugify(text) {
  return text.slice(0, 30).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Extract text content from children (handles arrays with icons + text)
function getTextFromChildren(children) {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) {
    // Find first string in array (skip React elements like icons)
    for (const child of children) {
      if (typeof child === 'string' && child.trim()) return child.trim();
    }
  }
  return null;
}

// Check if ID is auto-generated (not useful for selection)
function isGeneratedId(id) {
  if (!id) return true;
  // Radix UI generated IDs
  if (/^radix-/.test(id)) return true;
  // React useId pattern: :r0:, :r1a:, etc.
  if (/^:r[a-z0-9]+:$/.test(id)) return true;
  // Radix internal IDs: _r_3_, _r_3b_-form-item, etc.
  if (/^_r_[a-z0-9_]+/.test(id)) return true;
  // UUID-like strings
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return true;
  return false;
}

// Extract placeholder from SelectValue child (for SelectTrigger)
function getSelectValuePlaceholder(children) {
  if (!children) return null;
  // Single child
  if (children && typeof children === 'object' && children.props) {
    if (children.props.placeholder) return children.props.placeholder;
  }
  // Array of children
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child && typeof child === 'object' && child.props?.placeholder) {
        return child.props.placeholder;
      }
    }
  }
  return null;
}

// Extract icon component name from children (for icon-only buttons)
function getIconName(children) {
  if (!children) return null;
  // Single child - check if it's a React element with a component type
  if (children && typeof children === 'object' && !Array.isArray(children)) {
    const type = children.type;
    if (type) {
      const iconName = type.displayName || type.name;
      if (iconName && typeof iconName === 'string') {
        // Filter out generic names that aren't helpful
        const genericNames = ['Component', 'Icon', 'SVG', 'svg', 'ForwardRef', 'Anonymous'];
        if (!genericNames.includes(iconName)) {
          return slugify(iconName);
        }
      }
    }
  }
  // Array of children - look for single icon element (filter out nulls/strings)
  if (Array.isArray(children)) {
    const elements = children.filter(c => c && typeof c === 'object');
    if (elements.length === 1) {
      return getIconName(elements[0]);
    }
  }
  return null;
}

// Generate context identifier from props
function getContext(props, type) {
  if (!props) return null;

  // Get component name early - needed for input-specific logic
  const componentName = getComponentName(type);

  // Priority: data-field-name > textValue > value (non-input) > name > aria-label > placeholder > href > text > id (non-generated)
  // data-field-name is set by FormControl in shadcn forms
  if (props['data-field-name']) {
    return props['data-field-name'];
  }
  // textValue is used by Radix UI for menu item accessibility text
  // This helps differentiate dropdown items that might have icons but different textValue
  if (props.textValue) {
    return slugify(props.textValue);
  }
  // Skip value for input components - their value changes during user interaction
  // which causes selector instability (e.g., TextInput:typed-value -> TextInput:placeholder)
  const isInputComponent = /^(Input|TextInput|Textarea)$/i.test(componentName);
  if (props.value != null && props.value !== '' && !isInputComponent) {
    return slugify(String(props.value));
  }
  if (props.name) {
    return props.name;
  }
  if (props['aria-label']) {
    return slugify(props['aria-label']);
  }
  if (props.placeholder) {
    return slugify(props.placeholder);
  }
  // Special case: SelectTrigger - get placeholder from SelectValue child
  if (componentName === 'SelectTrigger') {
    const selectValuePlaceholder = getSelectValuePlaceholder(props.children);
    if (selectValuePlaceholder) {
      return slugify(selectValuePlaceholder);
    }
  }
  if (props.href) {
    // Extract last path segment from href
    const path = props.href.split('/').filter(Boolean).pop();
    if (path && !path.includes('?')) return path;
  }
  // Extract text from children (handles Icon + "Text" arrays)
  const childText = getTextFromChildren(props.children);
  if (childText) {
    return slugify(childText);
  }
  // Extract icon name from children (for icon-only buttons)
  const iconName = getIconName(props.children);
  if (iconName) {
    return iconName;
  }
  // Only use id if it's not auto-generated
  if (props.id && !isGeneratedId(props.id)) {
    return props.id;
  }
  return null;
}

// Determine if element should be tagged
function shouldTag(type, props) {
  // Skip native HTML elements - only tag React components.
  // This avoids collisions where <Button> renders <button> internally,
  // and the inner native element's tag overwrites the component's tag.
  // NOTE: If user apps start using raw HTML elements without component
  // wrappers, we may need to revisit this and tag native elements too.
  if (typeof type === 'string') {
    return false;
  }

  const name = getComponentName(type);

  // Tag by component name patterns (common UI component names)
  const tagPatterns = [
    /Button/i, /MenuItem/i, /SelectItem/i, /Option/i,
    /Tab/i, /Input/i, /Textarea/i, /Checkbox/i, /Radio/i,
    /Switch/i, /Slider/i, /Link/i, /TableRow/i, /TableCell/i,
    /ListItem/i, /NavItem/i, /SidebarMenu/i, /Card/i,
    /Dialog/i, /Sheet/i, /Popover/i, /Tooltip/i,
    /Trigger/i, /Toggle/i, /Accordion/i
  ];

  if (tagPatterns.some(pattern => pattern.test(name))) {
    return true;
  }

  // Tag by ARIA role
  const interactiveRoles = [
    'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'tab', 'row', 'cell', 'gridcell', 'listitem',
    'checkbox', 'radio', 'switch', 'slider', 'textbox',
    'combobox', 'listbox', 'menu', 'dialog', 'alertdialog'
  ];
  if (props?.role && interactiveRoles.includes(props.role)) {
    return true;
  }

  // Tag elements with click handlers
  if (props?.onClick || props?.onPress) {
    return true;
  }

  // Tag elements with tabindex (interactive)
  if (props?.tabIndex != null && props.tabIndex !== -1) {
    return true;
  }

  return false;
}

// Wrap JSX function to add data-cayu attribute
function wrapJsx(originalFn) {
  return function cayuJsx(type, props, key) {
    // Skip if not taggable
    if (!shouldTag(type, props)) {
      return originalFn(type, props, key);
    }

    const componentName = getComponentName(type);
    const context = getContext(props, type);
    const cayuValue = context ? componentName + ':' + context : componentName;

    // Inject ref that adds data-cayu attribute
    const originalRef = props?.ref;
    const enhancedProps = {
      ...props,
      ref: function cayuRef(node) {
        if (node && typeof node.setAttribute === 'function') {
          // Check for runtime-injected data-field-name (from FormControl via Slot/cloneElement)
          const fieldName = node.getAttribute('data-field-name');
          const finalValue = fieldName
            ? componentName + ':' + fieldName
            : cayuValue;

          // Allow overriding if:
          // 1. No existing tag, OR
          // 2. New tag has context (e.g. "Link:dashboard") and existing doesn't (e.g. "TooltipTrigger")
          //    This lets the actual interactive element override wrapper components
          const existingTag = node.getAttribute('data-cayu');
          const newHasContext = finalValue.includes(':');
          const existingHasContext = existingTag && existingTag.includes(':');

          if (!existingTag || (newHasContext && !existingHasContext)) {
            node.setAttribute('data-cayu', finalValue);
          }
        }
        // Call original ref
        if (typeof originalRef === 'function') {
          originalRef(node);
        } else if (originalRef && typeof originalRef === 'object') {
          originalRef.current = node;
        }
      }
    };

    return originalFn(type, enhancedProps, key);
  };
}

export const jsx = wrapJsx(_jsx);
export const jsxs = wrapJsx(_jsxs);
`

// Development JSX runtime (includes source info)
const jsxDevRuntimeCode = `
import * as ReactJSXDevRuntime from 'react/jsx-dev-runtime';

const _jsxDEV = ReactJSXDevRuntime.jsxDEV;
export const Fragment = ReactJSXDevRuntime.Fragment;

// Get component display name
function getComponentName(type) {
  if (typeof type === 'string') return type;
  if (typeof type === 'function') return type.displayName || type.name || 'Component';
  if (typeof type === 'object' && type !== null) {
    return type.displayName || type.render?.displayName || type.render?.name || 'Component';
  }
  return 'Unknown';
}

// Slugify text for use in selector
function slugify(text) {
  return text.slice(0, 30).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Extract text content from children (handles arrays with icons + text)
function getTextFromChildren(children) {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) {
    // Find first string in array (skip React elements like icons)
    for (const child of children) {
      if (typeof child === 'string' && child.trim()) return child.trim();
    }
  }
  return null;
}

// Check if ID is auto-generated (not useful for selection)
function isGeneratedId(id) {
  if (!id) return true;
  // Radix UI generated IDs
  if (/^radix-/.test(id)) return true;
  // React useId pattern: :r0:, :r1a:, etc.
  if (/^:r[a-z0-9]+:$/.test(id)) return true;
  // Radix internal IDs: _r_3_, _r_3b_-form-item, etc.
  if (/^_r_[a-z0-9_]+/.test(id)) return true;
  // UUID-like strings
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return true;
  return false;
}

// Extract placeholder from SelectValue child (for SelectTrigger)
function getSelectValuePlaceholder(children) {
  if (!children) return null;
  // Single child
  if (children && typeof children === 'object' && children.props) {
    if (children.props.placeholder) return children.props.placeholder;
  }
  // Array of children
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child && typeof child === 'object' && child.props?.placeholder) {
        return child.props.placeholder;
      }
    }
  }
  return null;
}

// Extract icon component name from children (for icon-only buttons)
function getIconName(children) {
  if (!children) return null;
  // Single child - check if it's a React element with a component type
  if (children && typeof children === 'object' && !Array.isArray(children)) {
    const type = children.type;
    if (type) {
      const iconName = type.displayName || type.name;
      if (iconName && typeof iconName === 'string') {
        // Filter out generic names that aren't helpful
        const genericNames = ['Component', 'Icon', 'SVG', 'svg', 'ForwardRef', 'Anonymous'];
        if (!genericNames.includes(iconName)) {
          return slugify(iconName);
        }
      }
    }
  }
  // Array of children - look for single icon element (filter out nulls/strings)
  if (Array.isArray(children)) {
    const elements = children.filter(c => c && typeof c === 'object');
    if (elements.length === 1) {
      return getIconName(elements[0]);
    }
  }
  return null;
}

// Generate context identifier from props
function getContext(props, type) {
  if (!props) return null;

  // Get component name early - needed for input-specific logic
  const componentName = getComponentName(type);

  // Priority: data-field-name > textValue > value (non-input) > name > aria-label > placeholder > href > text > id (non-generated)
  // data-field-name is set by FormControl in shadcn forms
  if (props['data-field-name']) {
    return props['data-field-name'];
  }
  // textValue is used by Radix UI for menu item accessibility text
  // This helps differentiate dropdown items that might have icons but different textValue
  if (props.textValue) {
    return slugify(props.textValue);
  }
  // Skip value for input components - their value changes during user interaction
  // which causes selector instability (e.g., TextInput:typed-value -> TextInput:placeholder)
  const isInputComponent = /^(Input|TextInput|Textarea)$/i.test(componentName);
  if (props.value != null && props.value !== '' && !isInputComponent) {
    return slugify(String(props.value));
  }
  if (props.name) {
    return props.name;
  }
  if (props['aria-label']) {
    return slugify(props['aria-label']);
  }
  if (props.placeholder) {
    return slugify(props.placeholder);
  }
  // Special case: SelectTrigger - get placeholder from SelectValue child
  if (componentName === 'SelectTrigger') {
    const selectValuePlaceholder = getSelectValuePlaceholder(props.children);
    if (selectValuePlaceholder) {
      return slugify(selectValuePlaceholder);
    }
  }
  if (props.href) {
    const path = props.href.split('/').filter(Boolean).pop();
    if (path && !path.includes('?')) return path;
  }
  // Extract text from children (handles Icon + "Text" arrays)
  const childText = getTextFromChildren(props.children);
  if (childText) {
    return slugify(childText);
  }
  // Extract icon name from children (for icon-only buttons)
  const iconName = getIconName(props.children);
  if (iconName) {
    return iconName;
  }
  // Only use id if it's not auto-generated
  if (props.id && !isGeneratedId(props.id)) {
    return props.id;
  }
  return null;
}

// Determine if element should be tagged
function shouldTag(type, props) {
  // Skip native HTML elements - only tag React components.
  // This avoids collisions where <Button> renders <button> internally,
  // and the inner native element's tag overwrites the component's tag.
  // NOTE: If user apps start using raw HTML elements without component
  // wrappers, we may need to revisit this and tag native elements too.
  if (typeof type === 'string') {
    return false;
  }

  const name = getComponentName(type);

  const tagPatterns = [
    /Button/i, /MenuItem/i, /SelectItem/i, /Option/i,
    /Tab/i, /Input/i, /Textarea/i, /Checkbox/i, /Radio/i,
    /Switch/i, /Slider/i, /Link/i, /TableRow/i, /TableCell/i,
    /ListItem/i, /NavItem/i, /SidebarMenu/i, /Card/i,
    /Dialog/i, /Sheet/i, /Popover/i, /Tooltip/i,
    /Trigger/i, /Toggle/i, /Accordion/i
  ];

  if (tagPatterns.some(pattern => pattern.test(name))) {
    return true;
  }

  const interactiveRoles = [
    'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'tab', 'row', 'cell', 'gridcell', 'listitem',
    'checkbox', 'radio', 'switch', 'slider', 'textbox',
    'combobox', 'listbox', 'menu', 'dialog', 'alertdialog'
  ];
  if (props?.role && interactiveRoles.includes(props.role)) {
    return true;
  }

  if (props?.onClick || props?.onPress) {
    return true;
  }

  if (props?.tabIndex != null && props.tabIndex !== -1) {
    return true;
  }

  return false;
}

export function jsxDEV(type, props, key, isStatic, source, self) {
  // Skip if not taggable
  if (!shouldTag(type, props)) {
    return _jsxDEV(type, props, key, isStatic, source, self);
  }

  const componentName = getComponentName(type);
  const context = getContext(props, type);
  const cayuValue = context ? componentName + ':' + context : componentName;

  const originalRef = props?.ref;
  const enhancedProps = {
    ...props,
    ref: function cayuRef(node) {
      if (node && typeof node.setAttribute === 'function') {
        // Check for runtime-injected data-field-name (from FormControl via Slot/cloneElement)
        const fieldName = node.getAttribute('data-field-name');
        const finalValue = fieldName
          ? componentName + ':' + fieldName
          : cayuValue;

        // Allow overriding if:
        // 1. No existing tag, OR
        // 2. New tag has context (e.g. "Link:dashboard") and existing doesn't (e.g. "TooltipTrigger")
        const existingTag = node.getAttribute('data-cayu');
        const newHasContext = finalValue.includes(':');
        const existingHasContext = existingTag && existingTag.includes(':');

        if (!existingTag || (newHasContext && !existingHasContext)) {
          node.setAttribute('data-cayu', finalValue);
        }
      }
      if (typeof originalRef === 'function') {
        originalRef(node);
      } else if (originalRef && typeof originalRef === 'object') {
        originalRef.current = node;
      }
    }
  };

  return _jsxDEV(type, enhancedProps, key, isStatic, source, self);
}
`

export function cayuTagger(): Plugin {
  return {
    name: 'cayu-tagger',
    enforce: 'pre',

    resolveId(id: string, importer: string | undefined) {
      // Don't intercept our own virtual modules
      if (importer?.includes('\0cayu-')) {
        return null
      }

      if (id === 'react/jsx-runtime') {
        return '\0cayu-jsx-runtime'
      }
      if (id === 'react/jsx-dev-runtime') {
        return '\0cayu-jsx-dev-runtime'
      }
      return null
    },

    load(id: string) {
      if (id === '\0cayu-jsx-runtime') {
        return jsxRuntimeCode
      }
      if (id === '\0cayu-jsx-dev-runtime') {
        return jsxDevRuntimeCode
      }
      return null
    }
  }
}

export default cayuTagger
