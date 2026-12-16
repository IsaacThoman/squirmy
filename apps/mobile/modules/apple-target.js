const path = require('node:path');

// Embedded Apple targets that the xcode package cannot create by name (Watch, App Clip).
function settingsByConfiguration(project, listId) {
  const objects = project.hash.project.objects;
  return Object.fromEntries(objects.XCConfigurationList[listId].buildConfigurations.map(({ value }) => {
    const configuration = objects.XCBuildConfiguration[value];
    return [configuration.name, configuration.buildSettings];
  }));
}

/** pbxproj strings: bare when they are a single word, quoted otherwise. */
const quote = value => {
  const text = String(value);
  return /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/.test(text) ? text : JSON.stringify(text);
};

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
      isa: 'XCBuildConfiguration', name, buildSettings: Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, quote(value)])),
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

module.exports = { addCopyPhase, addFiles, addGroup, addTarget, settingsByConfiguration };
