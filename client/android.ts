interface NativeElement {
  parentElement?: NativeElement | null;
  children?: ArrayLike<NativeElement>;
  nodeName: string;
  __internalInstanceHandle?: {
    stateNode?: { canonical?: { currentProps?: {
      testID?: string;
      placeholder?: string;
      editable?: boolean;
    } } };
  };
  setNativeProps?: (props: { placeholder: string }) => void;
}

function nativeProps(node: NativeElement) {
  return node.__internalInstanceHandle?.stateNode?.canonical?.currentProps;
}

export function previewAndroidPrompt(anchor: unknown, text: string) {
  let viewport = anchor as NativeElement | null | undefined;
  while (viewport && nativeProps(viewport)?.testID !== "composer-viewport") {
    viewport = viewport.parentElement;
  }
  if (!viewport) return;

  // Skip the scrolling conversation and any nested chat's composer.
  const inputs: NativeElement[] = [];
  function visit(node: NativeElement, inComposer: boolean) {
    const id = nativeProps(node)?.testID;
    if (id === "composer-dock-content" || id === "composer-viewport") return;
    if (inComposer && node.nodeName === "RN:PasteTextInput") {
      inputs.push(node);
      return;
    }
    for (const child of Array.from(node.children ?? [])) {
      visit(child, inComposer || id === "message-input-root");
    }
  }
  for (const child of Array.from(viewport.children ?? [])) visit(child, false);
  if (inputs.length !== 1) return;
  const input = inputs[0];
  const props = nativeProps(input);
  if (!input.setNativeProps || typeof props?.placeholder !== "string" || props.editable === false) return;
  input.setNativeProps({ placeholder: text });
  return () => input.setNativeProps?.({ placeholder: nativeProps(input)?.placeholder ?? props.placeholder! });
}
