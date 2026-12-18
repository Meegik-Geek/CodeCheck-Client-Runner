import type { LanguageAdapter } from "../types";
import { JavaScriptAdapter } from "./javascript-adapter";
import { PythonPyodideAdapter } from "./python-adapter";

const ADAPTER_FACTORIES: Record<string, () => LanguageAdapter> = {
  python: () => new PythonPyodideAdapter(),
  javascript: () => new JavaScriptAdapter(),
};

export function createLanguageAdapter(language: string): LanguageAdapter {
  const factory = ADAPTER_FACTORIES[language];
  if (!factory) {
    throw new Error(`Unsupported language: ${language}`);
  }
  return factory();
}
