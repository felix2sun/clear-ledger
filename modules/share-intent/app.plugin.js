/* global __dirname */
/**
 * share-intent config plugin
 *
 * Android：给 MainActivity 注入接收图片分享（ACTION_SEND / ACTION_SEND_MULTIPLE）的 intent-filter。
 * iOS：新增 "简账识图" Share Extension target，宿主与扩展共享 App Group 收件箱，并通过 URL Scheme 唤起宿主。
 *
 * 原生目录全自动生成，所有改动都必须经由本插件在 prebuild 时注入，禁止手改 ios/ android/。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  AndroidConfig,
  IOSConfig,
  withAndroidManifest,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
  createRunOncePlugin,
} = require('@expo/config-plugins');

const EXT_TARGET_NAME = 'ClearLedgerShare';
const EXT_DISPLAY_NAME = '简账识图';
const EXT_FOLDER_NAME = 'ShareExtension';
const INFO_PLIST_KEY_APP_GROUP = 'ClearLedgerShareAppGroup';
const APP_GROUPS_KEY = 'com.apple.security.application-groups';
const TEMPLATE_DIR = path.join(__dirname, 'templates');

/**
 * @param {import('@expo/config-plugins').ExpoConfig} config
 * @param {{ appGroupId?: string, scheme?: string }} props
 */
const withShareIntent = (config, props = {}) => {
  const scheme = props.scheme || config.scheme || 'clearledger';
  const appGroupId = props.appGroupId || `group.${config.ios?.bundleIdentifier || config.slug}`;

  if (config.ios?.bundleIdentifier) {
    ensureEasAppExtensionConfig(config, {
      hostBundleId: config.ios.bundleIdentifier,
      appGroupId,
    });
  }

  config = withAndroidManifest(config, (config) => {
    config.modResults = addAndroidShareIntentFilter(config.modResults);
    return config;
  });

  config = withInfoPlist(config, (config) => {
    config.modResults[INFO_PLIST_KEY_APP_GROUP] = appGroupId;
    return config;
  });

  config = withEntitlementsPlist(config, (config) => {
    const groups = Array.isArray(config.modResults[APP_GROUPS_KEY])
      ? config.modResults[APP_GROUPS_KEY]
      : [];
    if (!groups.includes(appGroupId)) {
      groups.push(appGroupId);
    }
    config.modResults[APP_GROUPS_KEY] = groups;
    return config;
  });

  config = withXcodeProject(config, (config) => {
    const projectName =
      config.modRequest.projectName || IOSConfig.XcodeUtils.getProjectName(config.modRequest.projectRoot);
    const hostBundleId = config.ios?.bundleIdentifier;
    if (!hostBundleId) {
      throw new Error('share-intent 插件需要在 app.json 的 expo.ios.bundleIdentifier 配置宿主 Bundle ID');
    }

    writeShareExtensionFiles(config.modRequest.projectRoot, { projectName, appGroupId, scheme });

    const project = config.modResults;
    const teamId = config.ios?.appleTeamId || readHostTeamId(project);
    addShareExtensionTarget(project, {
      projectName,
      hostBundleId,
      teamId,
      version: config.version || '1.0.0',
      buildNumber: config.ios?.buildNumber || config.version || '1',
      deploymentTarget: config.ios?.deploymentTarget,
    });
    return config;
  });

  return config;
};

module.exports = createRunOncePlugin(withShareIntent, 'share-intent');

// ---------------------------------------------------------------------------
// EAS Build iOS App Extension 元数据
// ---------------------------------------------------------------------------

function ensureEasAppExtensionConfig(config, { hostBundleId, appGroupId }) {
  const extBundleId = `${hostBundleId}.Share`;
  config.extra = config.extra || {};
  config.extra.eas = config.extra.eas || {};
  config.extra.eas.build = config.extra.eas.build || {};
  config.extra.eas.build.experimental = config.extra.eas.build.experimental || {};
  config.extra.eas.build.experimental.ios = config.extra.eas.build.experimental.ios || {};

  const existing = Array.isArray(config.extra.eas.build.experimental.ios.appExtensions)
    ? config.extra.eas.build.experimental.ios.appExtensions
    : [];
  const nextEntry = {
    targetName: EXT_TARGET_NAME,
    bundleIdentifier: extBundleId,
    entitlements: {
      [APP_GROUPS_KEY]: [appGroupId],
    },
  };

  const idx = existing.findIndex(
    (item) => item && (item.targetName === EXT_TARGET_NAME || item.bundleIdentifier === extBundleId)
  );
  if (idx >= 0) {
    existing[idx] = {
      ...existing[idx],
      ...nextEntry,
      entitlements: {
        ...(existing[idx].entitlements || {}),
        [APP_GROUPS_KEY]: Array.from(
          new Set([
            ...(Array.isArray(existing[idx].entitlements?.[APP_GROUPS_KEY])
              ? existing[idx].entitlements[APP_GROUPS_KEY]
              : []),
            appGroupId,
          ])
        ),
      },
    };
  } else {
    existing.push(nextEntry);
  }
  config.extra.eas.build.experimental.ios.appExtensions = existing;
}

// ---------------------------------------------------------------------------
// Android
// ---------------------------------------------------------------------------

function addAndroidShareIntentFilter(androidManifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(androidManifest);
  const filters = activity['intent-filter'] || [];
  const hasSendFilter = filters.some((filter) =>
    (filter.action || []).some((action) => action.$['android:name'] === 'android.intent.action.SEND')
  );
  const hasSendMultipleFilter = filters.some((filter) =>
    (filter.action || []).some(
      (action) => action.$['android:name'] === 'android.intent.action.SEND_MULTIPLE'
    )
  );

  const additions = [];
  if (!hasSendFilter) {
    additions.push(createImageShareFilter(['android.intent.action.SEND']));
  }
  if (!hasSendMultipleFilter) {
    additions.push(createImageShareFilter(['android.intent.action.SEND_MULTIPLE']));
  }
  if (additions.length > 0) {
    activity['intent-filter'] = [...filters, ...additions];
  }
  return androidManifest;
}

function createImageShareFilter(actions) {
  return {
    action: actions.map((name) => ({ $: { 'android:name': name } })),
    category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
    data: [{ $: { 'android:mimeType': 'image/*' } }],
  };
}

// ---------------------------------------------------------------------------
// iOS：扩展 target 文件
// ---------------------------------------------------------------------------

function writeShareExtensionFiles(projectRoot, { projectName, appGroupId, scheme }) {
  const extDir = path.join(projectRoot, 'ios', projectName, EXT_FOLDER_NAME);
  fs.mkdirSync(extDir, { recursive: true });

  const render = (file) =>
    fs
      .readFileSync(path.join(TEMPLATE_DIR, file), 'utf8')
      .replaceAll('__APP_GROUP_ID__', appGroupId)
      .replaceAll('__HOST_URL__', `${scheme}://share`)
      .replaceAll('__DISPLAY_NAME__', EXT_DISPLAY_NAME);

  for (const file of ['ShareViewController.swift', 'Info.plist', 'ShareExtension.entitlements']) {
    const targetName = file === 'ShareExtension.entitlements' ? `${EXT_TARGET_NAME}.entitlements` : file;
    fs.writeFileSync(path.join(extDir, targetName), render(file));
  }
}

// ---------------------------------------------------------------------------
// iOS：pbxproj 中新增 Share Extension target
// ---------------------------------------------------------------------------

function readHostTeamId(project) {
  const app = project.getTarget('com.apple.product-type.application');
  const configs = IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
    project,
    app.target.buildConfigurationList
  );
  for (const [, config] of configs) {
    const team = config.buildSettings.DEVELOPMENT_TEAM;
    if (team) {
      return IOSConfig.XcodeUtils.unquote(team);
    }
  }
  return null;
}

function addShareExtensionTarget(
  project,
  { projectName, hostBundleId, teamId, version, buildNumber, deploymentTarget }
) {
  const objects = project.hash.project.objects;
  const isAlreadyAdded = Object.entries(objects.PBXNativeTarget || {}).some(
    ([key, item]) => !key.endsWith('_comment') && item && unquote(item.name) === EXT_TARGET_NAME
  );
  if (isAlreadyAdded) {
    return;
  }

  const pbxProject = project.getFirstProject().firstProject;
  const appTargetEntry = project.getTarget('com.apple.product-type.application');
  const app = appTargetEntry.target;
  const extDir = `${projectName}/${EXT_FOLDER_NAME}`;
  const productFile = `${EXT_TARGET_NAME}.appex`;

  // 文件引用（extDir 可能含非 ASCII 字符如“简账”，统一加双引号以符合 OpenStep pbxproj 语法）
  const sourceRef = createPbxUuid();
  const plistRef = createPbxUuid();
  const entitlementsRef = createPbxUuid();
  const productRef = createPbxUuid();
  Object.assign(objects.PBXFileReference || (objects.PBXFileReference = {}), {
    [`${sourceRef}_comment`]: 'ShareViewController.swift',
    [sourceRef]: {
      isa: 'PBXFileReference',
      lastKnownFileType: 'sourcecode.swift',
      path: `"${extDir}/ShareViewController.swift"`,
      sourceTree: '"<group>"',
    },
    [`${plistRef}_comment`]: 'ShareExtension Info.plist',
    [plistRef]: {
      isa: 'PBXFileReference',
      fileEncoding: 4,
      lastKnownFileType: 'text.plist.xml',
      path: `"${extDir}/Info.plist"`,
      sourceTree: '"<group>"',
    },
    [`${entitlementsRef}_comment`]: `${EXT_TARGET_NAME}.entitlements`,
    [entitlementsRef]: {
      isa: 'PBXFileReference',
      fileEncoding: 4,
      lastKnownFileType: 'text.plist.entitlements',
      path: `"${extDir}/${EXT_TARGET_NAME}.entitlements"`,
      sourceTree: '"<group>"',
    },
    [`${productRef}_comment`]: productFile,
    [productRef]: {
      isa: 'PBXFileReference',
      explicitFileType: 'wrapper.app-extension',
      includeInIndex: 0,
      path: productFile,
      sourceTree: 'BUILT_PRODUCTS_DIR',
    },
  });

  // BuildFile
  const sourceBuildFile = createPbxUuid();
  const productBuildFile = createPbxUuid();
  Object.assign(objects.PBXBuildFile || (objects.PBXBuildFile = {}), {
    [`${sourceBuildFile}_comment`]: 'ShareViewController.swift in Sources',
    [sourceBuildFile]: { isa: 'PBXBuildFile', fileRef: sourceRef },
    [`${productBuildFile}_comment`]: `${productFile} in Embed App Extensions`,
    [productBuildFile]: {
      isa: 'PBXBuildFile',
      fileRef: productRef,
      settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] },
    },
  });

  // Sources 阶段
  const sourcesPhase = createPbxUuid();
  Object.assign(objects.PBXSourcesBuildPhase || (objects.PBXSourcesBuildPhase = {}), {
    [`${sourcesPhase}_comment`]: 'Sources',
    [sourcesPhase]: {
      isa: 'PBXSourcesBuildPhase',
      buildActionMask: 2147483647,
      files: [{ value: sourceBuildFile, comment: 'ShareViewController.swift in Sources' }],
      runOnlyForDeploymentPostprocessing: 0,
    },
  });

  // Build configurations
  const configEntries = ['Debug', 'Release'].map((name) => ({
    value: createPbxUuid(),
    comment: `${EXT_TARGET_NAME} ${name}`,
  }));
  const configList = createPbxUuid();
  for (const { value, comment } of configEntries) {
    const name = comment.replace(`${EXT_TARGET_NAME} `, '');
    Object.assign(objects.XCBuildConfiguration || (objects.XCBuildConfiguration = {}), {
      [`${value}_comment`]: comment,
      [value]: {
        isa: 'XCBuildConfiguration',
        buildSettings: createExtensionBuildSettings({
          extDir,
          hostBundleId,
          teamId,
          version,
          buildNumber,
          deploymentTarget,
          isDebug: name === 'Debug',
        }),
        name,
      },
    });
  }
  Object.assign(objects.XCConfigurationList || (objects.XCConfigurationList = {}), {
    [`${configList}_comment`]: `Build configuration list for PBXNativeTarget "${EXT_TARGET_NAME}"`,
    [configList]: {
      isa: 'XCConfigurationList',
      buildConfigurations: configEntries,
      defaultConfigurationIsVisible: 0,
      defaultConfigurationName: 'Release',
    },
  });

  // NativeTarget
  const extTarget = createPbxUuid();
  Object.assign(objects.PBXNativeTarget || (objects.PBXNativeTarget = {}), {
    [`${extTarget}_comment`]: EXT_TARGET_NAME,
    [extTarget]: {
      isa: 'PBXNativeTarget',
      buildConfigurationList: configList,
      buildPhases: [{ value: sourcesPhase, comment: 'Sources' }],
      buildRules: [],
      dependencies: [],
      name: `"${EXT_TARGET_NAME}"`,
      productName: `"${EXT_TARGET_NAME}"`,
      productReference: productRef,
      productType: '"com.apple.product-type.app-extension"',
    },
  });
  pbxProject.targets.push({ value: extTarget, comment: EXT_TARGET_NAME });

  // TargetAttributes：声明自动签名与 Team
  pbxProject.attributes = pbxProject.attributes || {};
  pbxProject.attributes.TargetAttributes = pbxProject.attributes.TargetAttributes || {};
  pbxProject.attributes.TargetAttributes[extTarget] = {
    ProvisioningStyle: 'Automatic',
    ...(teamId ? { DevelopmentTeam: `"${teamId}"` } : {}),
  };

  // 为宿主 target 添加对 Share Extension 的目标依赖，确保 clean build / EAS Build 先编译扩展
  objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
  objects.PBXTargetDependency = objects.PBXTargetDependency || {};
  app.dependencies = app.dependencies || [];
  project.addTargetDependency(appTargetEntry.uuid, [extTarget]);

  // 宿主 "Embed App Extensions" 阶段
  const embedPhase = findOrCreateEmbedAppExtensionsPhase(project, app);
  embedPhase.files.push({ value: productBuildFile, comment: `${productFile} in Embed App Extensions` });

  // 分组：Products 里加产物，主分组下加 ShareExtension 目录
  const groups = Object.entries(objects.PBXGroup || {}).filter(([key]) => !key.endsWith('_comment'));
  const productsGroup = groups.find(([, group]) => group && unquote(group.name) === 'Products')?.[1];
  const mainGroup = objects.PBXGroup[pbxProject.mainGroup];
  productsGroup?.children.push({ value: productRef, comment: productFile });

  const extGroup = createPbxUuid();
  Object.assign(objects.PBXGroup || (objects.PBXGroup = {}), {
    [`${extGroup}_comment`]: EXT_FOLDER_NAME,
    [extGroup]: {
      isa: 'PBXGroup',
      children: [sourceRef, entitlementsRef, plistRef],
      name: EXT_FOLDER_NAME,
      sourceTree: '"<group>"',
    },
  });
  mainGroup?.children.splice(1, 0, { value: extGroup, comment: EXT_FOLDER_NAME });
}

function findOrCreateEmbedAppExtensionsPhase(project, app) {
  const objects = project.hash.project.objects;
  const existing = (app.buildPhases || []).find((entry) => {
    const phase = objects.PBXCopyFilesBuildPhase?.[entry.value];
    return (
      entry.comment === 'Embed App Extensions' ||
      (phase && unquote(phase.name) === 'Embed App Extensions')
    );
  });
  if (existing) {
    return objects.PBXCopyFilesBuildPhase[existing.value];
  }
  const phaseId = createPbxUuid();
  Object.assign(objects.PBXCopyFilesBuildPhase || (objects.PBXCopyFilesBuildPhase = {}), {
    [`${phaseId}_comment`]: 'Embed App Extensions',
    [phaseId]: {
      isa: 'PBXCopyFilesBuildPhase',
      buildActionMask: 2147483647,
      dstPath: '""',
      dstSubfolderSpec: 13,
      files: [],
      name: '"Embed App Extensions"',
      runOnlyForDeploymentPostprocessing: 0,
    },
  });
  app.buildPhases.push({ value: phaseId, comment: 'Embed App Extensions' });
  return objects.PBXCopyFilesBuildPhase[phaseId];
}

function createExtensionBuildSettings({
  extDir,
  hostBundleId,
  teamId,
  version,
  buildNumber,
  deploymentTarget,
  isDebug,
}) {
  const settings = {
    APPLICATION_EXTENSION_API_ONLY: 'YES',
    CLANG_ENABLE_MODULES: 'YES',
    CODE_SIGN_ENTITLEMENTS: `"${extDir}/${EXT_TARGET_NAME}.entitlements"`,
    CODE_SIGN_STYLE: 'Automatic',
    CURRENT_PROJECT_VERSION: `"${buildNumber}"`,
    ENABLE_USER_SCRIPT_SANDBOXING: 'YES',
    INFOPLIST_FILE: `"${extDir}/Info.plist"`,
    IPHONEOS_DEPLOYMENT_TARGET: `"${deploymentTarget || '16.4'}"`,
    LD_RUNPATH_SEARCH_PATHS:
      '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
    MARKETING_VERSION: `"${version}"`,
    PRODUCT_BUNDLE_IDENTIFIER: `"${hostBundleId}.Share"`,
    PRODUCT_NAME: `"${EXT_TARGET_NAME}"`,
    SKIP_INSTALL: 'YES',
    SWIFT_EMIT_LOC_STRINGS: 'NO',
    SWIFT_VERSION: '5.0',
    TARGETED_DEVICE_FAMILY: '"1,2"',
    VERSIONING_SYSTEM: 'apple-generic',
  };
  if (teamId) {
    settings.DEVELOPMENT_TEAM = `"${teamId}"`;
  }
  if (isDebug) {
    settings.GCC_PREPROCESSOR_DEFINITIONS = '("DEBUG=1", "$(inherited)")';
    settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS = 'DEBUG';
    settings.SWIFT_OPTIMIZATION_LEVEL = '"-Onone"';
  }
  return settings;
}

function unquote(value) {
  return typeof value === 'string' ? value.replace(/^"(.*)"$/, '$1') : '';
}

/** pbxproj 对象 ID：24 位大写十六进制 */
function createPbxUuid() {
  return crypto.randomBytes(12).toString('hex').toUpperCase();
}
