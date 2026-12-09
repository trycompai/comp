// Compares attribute values directly instead of building a selector from
// page-settable data, so no attribute value can make the lookup throw.
export function findElementByAttributeValue(params: {
  root: ParentNode;
  attribute: string;
  value: string;
}): Element | null {
  for (const element of params.root.querySelectorAll(`[${params.attribute}]`)) {
    if (element.getAttribute(params.attribute) === params.value) return element;
  }
  return null;
}
