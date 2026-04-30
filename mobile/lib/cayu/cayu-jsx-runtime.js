/**
 * Cayu Element Tagger - JSX Runtime for Expo/Metro
 *
 * Wraps React's JSX runtime to add data-cayu attributes to DOM elements.
 * This enables reliable element selection for browser automation in Expo Web.
 */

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
  if (!text) return null;
  return String(text).slice(0, 30).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Extract text content from children (handles React Native's nested structure)
function getTextFromChildren(children, depth = 0) {
  // Prevent infinite recursion
  if (depth > 3) return null;

  if (typeof children === 'string') return children.trim() || null;
  if (typeof children === 'number') return String(children);

  if (Array.isArray(children)) {
    for (const child of children) {
      const text = getTextFromChildren(child, depth + 1);
      if (text) return text;
    }
  }

  // Handle React elements - look for text in their children
  if (children && typeof children === 'object') {
    // Check if it's a React element with props.children
    if (children.props?.children) {
      return getTextFromChildren(children.props.children, depth + 1);
    }
  }

  return null;
}

// Check if ID is auto-generated (not useful for selection)
function isGeneratedId(id) {
  if (!id) return true;
  if (/^radix-/.test(id)) return true;
  if (/^:r[a-z0-9]+:$/.test(id)) return true;
  if (/^_r_[a-z0-9_]+/.test(id)) return true;
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return true;
  return false;
}

// Extract icon component name from children (for icon-only buttons)
function getIconName(children) {
  if (!children) return null;
  if (children && typeof children === 'object' && !Array.isArray(children)) {
    const type = children.type;
    if (type) {
      const iconName = type.displayName || type.name;
      if (iconName && typeof iconName === 'string') {
        const genericNames = ['Component', 'Icon', 'SVG', 'svg', 'ForwardRef', 'Anonymous'];
        if (!genericNames.includes(iconName)) {
          return slugify(iconName);
        }
      }
    }
  }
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

  // React Native specific: accessibilityLabel is common
  if (props.accessibilityLabel) {
    return slugify(props.accessibilityLabel);
  }
  // testID is commonly used in RN for testing
  if (props.testID) {
    return slugify(props.testID);
  }
  if (props['data-field-name']) {
    return props['data-field-name'];
  }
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
  if (props.href) {
    const path = props.href.split('/').filter(Boolean).pop();
    if (path && !path.includes('?')) return path;
  }
  const childText = getTextFromChildren(props.children);
  if (childText) {
    return slugify(childText);
  }
  const iconName = getIconName(props.children);
  if (iconName) {
    return iconName;
  }
  if (props.id && !isGeneratedId(props.id)) {
    return props.id;
  }
  return null;
}

// Determine if element should be tagged
function shouldTag(type, props) {
  // Skip native HTML elements
  if (typeof type === 'string') {
    return false;
  }

  const name = getComponentName(type);

  // Skip generic/internal components
  if (!name || name === 'Component' || name === 'Unknown' || name === 'ForwardRef') {
    return false;
  }

  // Skip lowercase names - likely native HTML elements (span, div, etc.)
  // rendered via Radix Primitive or similar
  if (name[0] === name[0].toLowerCase()) {
    return false;
  }

  // Skip Radix Primitive.* components
  if (/Primitive/i.test(name)) {
    return false;
  }

  // Skip View, Text, and other RN components that might spread props to DOM
  if (/^(View|Text|RCTView|RCTText|Animated|ScrollView|FlatList|Image)$/i.test(name)) {
    return false;
  }

  // Skip internal/wrapper components
  if (/^(Slot|Provider|Consumer|Context|Fragment|Suspense|Portal)$/i.test(name)) {
    return false;
  }

  // Only tag React Native components that properly handle dataSet
  // Do NOT tag @rn-primitives or Radix-based components (SelectTrigger, TabsTrigger, etc.)
  // as they use Radix internally which spreads props to native DOM elements
  const tagPatterns = [
    /^Button$/i,
    /^Pressable$/i,
    /^TouchableOpacity$/i,
    /^TouchableHighlight$/i,
    /^TouchableWithoutFeedback$/i,
    /^TextInput$/i,
    /^Input$/i,
    /^Textarea$/i,
  ];

  if (tagPatterns.some(pattern => pattern.test(name))) {
    return true;
  }

  return false;
}

// Wrap JSX function to add data-cayu attribute
function wrapJsx(originalFn) {
  return function cayuJsx(type, props, key) {
    if (!shouldTag(type, props)) {
      return originalFn(type, props, key);
    }

    const componentName = getComponentName(type);
    const context = getContext(props, type);
    const cayuValue = context ? componentName + ':' + context : componentName;

    // React Native Web requires dataSet prop to add data-* attributes to DOM
    // dataSet={{ cayu: 'value' }} becomes data-cayu="value" on the DOM element
    const existingDataSet = props?.dataSet || {};
    const enhancedProps = {
      ...props,
      dataSet: {
        ...existingDataSet,
        cayu: existingDataSet.cayu || cayuValue,
      },
    };

    return originalFn(type, enhancedProps, key);
  };
}

export const jsx = wrapJsx(_jsx);
export const jsxs = wrapJsx(_jsxs);
