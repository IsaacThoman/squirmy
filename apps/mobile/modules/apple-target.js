const path = require('node:path');

// Embedded Apple targets that the xcode package cannot create by name (Watch, App Clip).

/** Strip one layer of matching pbxproj quotes so inherited settings are not double-quoted. */
const unquote = value => {
  if (value == null) return '';
  const text = String(value);
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return text;
    }
  }
  return text;
};

/** pbxproj strings: bare when they are a single word, quoted otherwise. */
const quote = value => {
  const text = unquote(value);
  return /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/.test(text) ? text : JSON.stringify(text);
};

function settingsByConfiguration(project, listId) {
  const objects = project.hash.project.objects;
  return Object.fromEntries(objects.XCConfigurationList[listId].buildConfigurations.map(({ value }) => {
    const configuration = objects.XCBuildConfiguration[value];
    return [unquote(configuration.name), configuration.buildSettings];
  }));
}

function findTarget(project, name) {
  const targets = project.hash.project.objects.PBXNativeTarget ?? {};
  for (const [uuid, target] of Object.entries(targets)) {
    if (uuid.endsWith('_comment') || typeof target !== 'object' || !target) continue;
    if (target.name != null && unquote(target.name) === name) return { uuid, target };
  }
  return null;
}

function findGroup(project, folder) {
  const groups = project.hash.project.objects.PBXGroup ?? {};
  for (const [uuid, group] of Object.entries(groups)) {
    if (uuid.endsWith('_comment') || typeof group !== 'object' || !group) continue;
    if ((group.name != null && unquote(group.name) === folder)
      || (group.path != null && unquote(group.path) === folder)) {
      return { uuid, group };
    }
  }
  return null;
}

/** One group with a reference to each file, relative to its folder. */
function addGroup(project, folder, files) {
  const objects = project.hash.project.objects;
  const { uuid, pbxGroup } = project.addPbxGroup([], folder, folder);
  const references = new Map();
  for (const file of new Set(files)) {
    const ref = project.generateUuid();
    objects.PBXFileReference[ref] = { isa: 'PBXFileReference', lastKnownFileType: fileType(file), path: quote(file), sourceTree: '"<group>"' };
    objects.PBXFileReference[`${ref}_comment`] = path.basename(file);
    pbxGroup.children.push({ value: ref, comment: path.basename(file) });
    references.set(file, ref);
  }
  const mainGroup = objects.PBXProject[project.hash.project.rootObject].mainGroup;
  objects.PBXGroup[mainGroup].children.push({ value: uuid, comment: folder });
  return references;
}

/**
 * Reconciles a folder group's file references to match `files`, reusing existing UUIDs
 * and returning removed/duplicate reference UUIDs so callers can prune build phases.
 */
function syncGroup(project, folder, files) {
  const objects = project.hash.project.objects;
  let found = findGroup(project, folder);
  if (!found) {
    const added = project.addPbxGroup([], folder, folder);
    const mainGroup = objects.PBXProject[project.hash.project.rootObject].mainGroup;
    objects.PBXGroup[mainGroup].children.push({ value: added.uuid, comment: folder });
    found = { uuid: added.uuid, group: added.pbxGroup };
  }
  const pbxGroup = found.group;
  const existingByPath = new Map();
  const previousRefs = new Set();
  const nonFileChildren = [];
  for (const child of pbxGroup.children ?? []) {
    const refObj = objects.PBXFileReference?.[child.value];
    if (!refObj) {
      nonFileChildren.push(child);
      continue;
    }
    previousRefs.add(child.value);
    const filePath = unquote(refObj.path);
    if (!existingByPath.has(filePath)) existingByPath.set(filePath, child.value);
  }

  const references = new Map();
  const keptRefs = new Set();
  const nextChildren = [...nonFileChildren];
  for (const file of new Set(files)) {
    const basename = path.basename(file);
    const ref = existingByPath.get(file) ?? project.generateUuid();
    objects.PBXFileReference[ref] = {
      isa: 'PBXFileReference',
      lastKnownFileType: fileType(file),
      path: quote(file),
      sourceTree: '"<group>"',
    };
    objects.PBXFileReference[`${ref}_comment`] = basename;
    nextChildren.push({ value: ref, comment: basename });
    references.set(file, ref);
    keptRefs.add(ref);
  }
  pbxGroup.children = nextChildren;
  const staleRefs = new Set([...previousRefs].filter(ref => !keptRefs.has(ref)));
  return { references, previousRefs, staleRefs };
}

function fileType(file) {
  if (file.endsWith('.swift')) return 'sourcecode.swift';
  if (file.endsWith('.xcassets')) return 'folder.assetcatalog';
  if (file.endsWith('.plist')) return 'text.plist.xml';
  if (file.endsWith('.entitlements')) return 'text.plist.entitlements';
  if (file.endsWith('.xcstrings')) return 'text.json.xcstrings';
  if (file.endsWith('.xcprivacy')) return 'text.xml';
  if (file.endsWith('.json')) return 'text.json';
  return 'file';
}

/** Swift compiles; property lists, entitlements and notes don't ship; anything else is a resource. */
function phaseOf(file) {
  if (file.endsWith('.swift')) return 'Sources';
  if (/\.(plist|entitlements|md)$/.test(file)) return null;
  return 'Resources';
}

/** A native target with its own configurations, product, and Sources, Frameworks and Resources phases. */
function addTarget(project, target, configurations, references, files) {
  const objects = project.hash.project.objects;
  const uuid = project.generateUuid();
  const list = project.addXCConfigurationList(
    Object.entries(configurations).map(([name, settings]) => ({
      isa: 'XCBuildConfiguration',
      name: quote(name),
      buildSettings: Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, quote(value)])),
    })),
    'Release', `Build configuration list for PBXNativeTarget "${target.name}"`,
  );
  const productName = `${target.name}.${target.product.extension}`;
  const productRef = project.generateUuid();
  objects.PBXFileReference[productRef] = {
    isa: 'PBXFileReference', explicitFileType: quote(target.product.fileType), includeInIndex: 0, path: quote(productName), sourceTree: 'BUILT_PRODUCTS_DIR',
  };
  objects.PBXFileReference[`${productRef}_comment`] = productName;
  project.pbxGroupByName('Products')?.children.push({ value: productRef, comment: productName });
  const nativeTarget = {
    isa: 'PBXNativeTarget', buildConfigurationList: list.uuid, buildConfigurationList_comment: `Build configuration list for PBXNativeTarget "${target.name}"`,
    buildPhases: [], buildRules: [], dependencies: [], name: quote(target.name), productName: quote(target.name),
    productReference: productRef, productReference_comment: productName, productType: quote(target.product.type),
  };
  objects.PBXNativeTarget[uuid] = nativeTarget;
  objects.PBXNativeTarget[`${uuid}_comment`] = target.name;
  project.addToPbxProjectSection({ uuid, pbxNativeTarget: { name: target.name } });

  const phases = { Sources: project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', uuid).buildPhase };
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', uuid);
  phases.Resources = project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', uuid).buildPhase;
  addFiles(project, references, files, phases);
  return { uuid, target: nativeTarget, productRef, productName };
}

/** Updates an existing target's build configurations and adds any newly introduced ones. */
function syncConfigurations(project, target, configurations, { removeIfMissing = [] } = {}) {
  const objects = project.hash.project.objects;
  const list = objects.XCConfigurationList[target.buildConfigurationList];
  const existingByName = new Map();
  for (const { value } of list.buildConfigurations) {
    const configuration = objects.XCBuildConfiguration[value];
    if (configuration) existingByName.set(unquote(configuration.name), configuration);
  }
  for (const [name, settings] of Object.entries(configurations)) {
    const quoted = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, quote(value)]));
    const existing = existingByName.get(name);
    if (existing) {
      existing.buildSettings ??= {};
      Object.assign(existing.buildSettings, quoted);
      for (const key of removeIfMissing) {
        if (!(key in settings)) delete existing.buildSettings[key];
      }
    } else {
      const uuid = project.generateUuid();
      objects.XCBuildConfiguration[uuid] = { isa: 'XCBuildConfiguration', name: quote(name), buildSettings: quoted };
      objects.XCBuildConfiguration[`${uuid}_comment`] = name;
      list.buildConfigurations.push({ value: uuid, comment: name });
    }
  }
}

/** Copies built products into `parent`'s bundle (13: PlugIns; 16: the products folder, with `dstPath`). */
function addCopyPhase(project, parent, name, spec, dstPath, products) {
  const objects = project.hash.project.objects;
  const uuid = project.generateUuid();
  const files = products.map(product => {
    const buildFile = project.generateUuid();
    const comment = `${product.productName} in ${name}`;
    // Signed again as part of the app that embeds it.
    objects.PBXBuildFile[buildFile] = {
      isa: 'PBXBuildFile', fileRef: product.productRef, fileRef_comment: product.productName, settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] },
    };
    objects.PBXBuildFile[`${buildFile}_comment`] = comment;
    return { value: buildFile, comment };
  });
  objects.PBXCopyFilesBuildPhase ??= {};
  objects.PBXCopyFilesBuildPhase[uuid] = {
    isa: 'PBXCopyFilesBuildPhase', buildActionMask: 2147483647, dstPath, dstSubfolderSpec: spec, files, name: quote(name), runOnlyForDeploymentPostprocessing: 0,
  };
  objects.PBXCopyFilesBuildPhase[`${uuid}_comment`] = name;
  parent.target.buildPhases.push({ value: uuid, comment: name });
}

/** A file that belongs to two targets has one reference and a build file in each. */
function addFiles(project, references, files, phases) {
  const objects = project.hash.project.objects;
  for (const file of files) {
    const phase = phaseOf(file);
    if (!phase) continue;
    const buildFile = project.generateUuid();
    const comment = `${path.basename(file)} in ${phase}`;
    objects.PBXBuildFile[buildFile] = { isa: 'PBXBuildFile', fileRef: references.get(file), fileRef_comment: path.basename(file) };
    objects.PBXBuildFile[`${buildFile}_comment`] = comment;
    phases[phase].files.push({ value: buildFile, comment });
  }
}

/**
 * Reconciles `phases` to contain exactly `files` (optionally scoping removals to `managedRefs`
 * so unrelated files in a shared host target phase are left untouched).
 */
function syncPhaseFiles(project, references, files, phases, { managedRefs } = {}) {
  const objects = project.hash.project.objects;
  objects.PBXBuildFile ??= {};
  const desiredByPhase = Object.fromEntries(Object.keys(phases).map(phaseName => [phaseName, []]));
  for (const file of new Set(files)) {
    const phaseName = phaseOf(file);
    if (!phaseName || !desiredByPhase[phaseName]) continue;
    const fileRef = references.get(file);
    if (fileRef) desiredByPhase[phaseName].push({ file, fileRef });
  }
  for (const [phaseName, phase] of Object.entries(phases)) {
    if (!phase) continue;
    const desired = desiredByPhase[phaseName];
    const desiredRefs = new Set(desired.map(item => item.fileRef));
    const seen = new Set();
    const kept = [];
    for (const entry of phase.files ?? []) {
      const buildFile = objects.PBXBuildFile[entry.value];
      const ref = buildFile?.fileRef;
      const managed = !managedRefs || (Boolean(ref) && managedRefs.has(ref));
      if (!managed) {
        kept.push(entry);
        continue;
      }
      if (ref && desiredRefs.has(ref) && !seen.has(ref)) {
        seen.add(ref);
        kept.push(entry);
      } else {
        delete objects.PBXBuildFile[entry.value];
        delete objects.PBXBuildFile[`${entry.value}_comment`];
      }
    }
    phase.files = kept;
    for (const { file, fileRef } of desired) {
      if (seen.has(fileRef)) continue;
      const buildFile = project.generateUuid();
      const basename = path.basename(file);
      const comment = `${basename} in ${phaseName}`;
      objects.PBXBuildFile[buildFile] = { isa: 'PBXBuildFile', fileRef, fileRef_comment: basename };
      objects.PBXBuildFile[`${buildFile}_comment`] = comment;
      phase.files.push({ value: buildFile, comment });
      seen.add(fileRef);
    }
  }
}

/** Deletes orphaned file references once no build file in the project refers to them. */
function pruneFileReferences(project, staleRefs) {
  if (!staleRefs.size) return;
  const objects = project.hash.project.objects;
  const referenced = new Set();
  for (const [key, entry] of Object.entries(objects.PBXBuildFile ?? {})) {
    if (key.endsWith('_comment') || typeof entry !== 'object' || !entry) continue;
    if (entry.fileRef) referenced.add(entry.fileRef);
  }
  for (const ref of staleRefs) {
    if (referenced.has(ref)) continue;
    delete objects.PBXFileReference[ref];
    delete objects.PBXFileReference[`${ref}_comment`];
  }
}

module.exports = {
  addCopyPhase,
  addFiles,
  addGroup,
  addTarget,
  findGroup,
  findTarget,
  pruneFileReferences,
  quote,
  settingsByConfiguration,
  syncConfigurations,
  syncGroup,
  syncPhaseFiles,
  unquote,
};
