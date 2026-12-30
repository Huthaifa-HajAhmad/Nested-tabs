const PERMISSIONS = ['alarms', 'storage', 'tabGroups', 'tabs', 'webNavigation'];

/** Settings that would give the extension access to web pages or show a new install warning. */
const FORBIDDEN_KEYS = [
  'content_scripts',
  'host_permissions',
  'optional_permissions',
  'optional_host_permissions',
  'externally_connectable',
];

const isEmpty = (value) => value === undefined || (Array.isArray(value) && value.length === 0);

/** Returns one message for each rule the manifest breaks. */
export function findManifestProblems(manifest) {
  const permissions = [...(manifest.permissions ?? [])].sort();
  const rules = [
    [manifest.manifest_version === 3, 'manifest_version must be 3'],
    [manifest.minimum_chrome_version === '137', 'minimum_chrome_version must be "137"'],
    [manifest.action?.default_popup === 'popup.html', 'action.default_popup must be "popup.html"'],
    [
      manifest.background?.service_worker === 'background.js',
      'background.service_worker must be "background.js"',
    ],
    [
      permissions.join() === PERMISSIONS.join(),
      `permissions must be exactly ${PERMISSIONS.join(', ')}, got ${permissions.join(', ')}`,
    ],
    // Without this rule, tabs of private windows could be written into saved snapshots.
    [manifest.incognito === 'not_allowed', 'incognito must be "not_allowed"'],
    [
      manifest.commands?._execute_action?.suggested_key?.default !== undefined,
      'commands._execute_action must suggest a keyboard shortcut',
    ],
    ...FORBIDDEN_KEYS.map((key) => [isEmpty(manifest[key]), `${key} must be absent`]),
  ];
  return rules.filter(([isMet]) => !isMet).map(([, message]) => message);
}
