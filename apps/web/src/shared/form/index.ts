// The public surface of the schema-driven form module (UX_SPEC 10.7, owner W6): a form generated from an engine's JSON
// schema and its `x-ligandry` annotations, and the tiny expression evaluator behind `visible_if`.
export { SchemaForm, ManagedList, visibleFields, type FieldBaseline, type SchemaFormProps } from './SchemaForm';
export { checkNumber, showNumber, type NumberCheck, type NumberFix } from './validate';
export { useCheckedNumber, rangeField, type CheckedNumber } from './useCheckedNumber';
export { evaluate } from './expression';
export { normalizeSchema, normalizePresets, defaultValues, groupTitle, catalogueKey, decimalsFor, type FieldKind, type FormField, type FormPreset, type FormRule, type Level, type NormalizedSchema } from './schema';
