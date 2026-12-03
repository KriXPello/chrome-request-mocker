import { resolveInputDefault } from "../../config/inputs";
import { datetimeInputAsRaw } from "../../config/datetime";
import { createDatetimeControl, createRelativeDatetimeControl } from "../controls/datetime-control";
import type { InputDescriptor, InputDescriptors, InputValue, InputValues } from "../../types";
import { storedInputAsRaw, type RawInputValues } from "./input-drafts";

interface InputControl {
  element: HTMLElement;
  getRawValue(): string;
  setRawValue(raw: string): void;
  getValue(now: number): InputValue | undefined;
}

export type InputControls = Record<string, InputControl>;

export function createInputEditor(
  inputs: Record<string, InputDescriptor & { required?: boolean }>,
  values: InputValues,
  draftValues: RawInputValues | null,
  onChange: (controls: InputControls) => void,
  onError: (error: unknown) => void
) {
  const element = document.createElement("div");
  element.className = "input-editor";
  const controls: InputControls = Object.create(null);
  for (const [id, descriptor] of Object.entries(inputs)) {
    const label = document.createElement("label");
    const heading = document.createElement("span");
    heading.className = "input-heading";
    const title = document.createElement("span");
    title.className = "input-title";
    const name = document.createElement("span");
    name.textContent = descriptor.name || id;
    title.append(name);
    if (descriptor.description) {
      const help = document.createElement("button");
      help.type = "button";
      help.className = "input-help";
      help.textContent = "?";
      help.title = descriptor.description;
      help.setAttribute("aria-label", descriptor.description);
      title.append(help);
    }
    heading.append(title);
    const metadata = document.createElement("small");
    metadata.className = "input-meta";
    metadata.textContent = descriptor.required === undefined ? descriptor.type
      : `${descriptor.type}, ${descriptor.required ? "required" : "optional"}`;
    heading.append(metadata);
    label.append(heading);
    const control = createInputControl(id, descriptor, label, values[id], draftValues?.[id]);
    controls[id] = control;
    if (Object.hasOwn(descriptor, "default")) {
      let defaultText = String(descriptor.default);
      if (descriptor.masked) defaultText = "••••••••";
      metadata.textContent = `${descriptor.type}, default: ${defaultText}`;

      const resetButton = document.createElement("button");
      resetButton.type = "button";
      resetButton.className = "input-reset-default";
      resetButton.title = "Reset to default";
      resetButton.setAttribute("aria-label", `Reset ${descriptor.name || id} to default`);
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "1.8");
      icon.setAttribute("stroke-linecap", "round");
      icon.setAttribute("stroke-linejoin", "round");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M3 11a9 9 0 1 1 2.64 6.36M3 4v7h7");
      icon.append(path);
      resetButton.append(icon);
      resetButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          const defaultValue = resolveInputDefault(descriptor, Date.now());
          control.setRawValue(storedInputAsRaw(descriptor, defaultValue));
          onChange(controls);
        } catch (error) {
          onError(error);
        }
      });
      label.append(resetButton);
    }
    label.addEventListener("input", () => onChange(controls));
    label.addEventListener("change", () => onChange(controls));
    element.append(label);
  }
  return { element, controls };
}

function createInputControl(
  id: string,
  descriptor: InputDescriptor,
  label: HTMLLabelElement,
  savedValue: InputValue | undefined,
  rawValue?: string
): InputControl {
  const name = descriptor.name || id;
  if (descriptor.type === "datetime") {
    label.className = "datetime-input";
    const raw = rawValue ?? datetimeInputAsRaw(savedValue);
    const control = createDatetimeControl(raw, savedValue, name);
    label.append(control.element);
    return control;
  }
  if (descriptor.type === "relative-datetime") {
    label.className = "datetime-input";
    const raw = rawValue ?? storedInputAsRaw(descriptor, savedValue);
    const control = createRelativeDatetimeControl(raw, savedValue, name, descriptor.format);
    label.append(control.element);
    return control;
  }
  if (descriptor.type === "boolean") {
    const select = document.createElement("select");
    for (const [optionValue, text] of [["", "Not set"], ["true", "true"], ["false", "false"]]) {
      const option = document.createElement("option");
      option.value = optionValue;
      option.textContent = text;
      select.append(option);
    }
    select.value = "";
    if (rawValue !== undefined) select.value = rawValue;
    else if (typeof savedValue === "boolean") select.value = String(savedValue);
    label.append(select);
    return {
      element: select,
      getRawValue: () => select.value,
      setRawValue: (raw) => { select.value = raw; },
      getValue() {
        if (select.value === "") return undefined;
        return select.value === "true";
      }
    };
  }

  if (descriptor.type === "number") {
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.value = String(rawValue ?? savedValue ?? "");
    label.append(input);
    return {
      element: input,
      getRawValue: () => input.value,
      setRawValue: (raw) => { input.value = raw; },
      getValue() {
        if (input.validity.badInput) throw new Error(`${name}: enter a valid finite number.`);
        if (input.value === "") return undefined;
        const number = Number(input.value);
        if (!Number.isFinite(number)) throw new Error(`${name}: enter a valid finite number.`);
        return number;
      }
    };
  }
  const input = document.createElement("input");
  input.type = "text";
  input.value = String(rawValue ?? savedValue ?? "");
  if (descriptor.masked) {
    input.type = "password";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = "Show";
    toggle.addEventListener("click", () => {
      if (input.type === "password") {
        input.type = "text";
        toggle.textContent = "Hide";
      } else {
        input.type = "password";
        toggle.textContent = "Show";
      }
    });
    label.append(input, toggle);
  } else {
    label.append(input);
  }
  return {
    element: input,
    getRawValue: () => input.value,
    setRawValue: (raw) => { input.value = raw; },
    getValue() {
      if (input.value === "") return undefined;
      return input.value;
    }
  };
}

export function collectRawInputValues(inputs: InputDescriptors, controls: InputControls) {
  const values: RawInputValues = Object.create(null);
  for (const id of Object.keys(inputs)) {
    values[id] = controls[id].getRawValue();
  }
  return values;
}

export function collectInputValues(inputs: InputDescriptors, controls: InputControls) {
  const values: InputValues = Object.create(null);
  const now = Date.now();
  for (const id of Object.keys(inputs)) {
    const value = controls[id].getValue(now);
    if (value !== undefined) values[id] = value;
  }
  return values;
}
