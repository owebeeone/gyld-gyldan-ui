export interface RequirementPriorityDefinition {
  choices: string[] | null;
  required: boolean;
}

export function isRequirementPriority(value: string, definition?: RequirementPriorityDefinition) {
  if (!definition) {
    return false;
  }
  if (value === '') {
    return !definition.required;
  }
  return definition.choices === null || definition.choices.includes(value);
}

export function priorityLabel(value: string) {
  const words = value.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
