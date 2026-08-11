'use strict'

const ts = require('typescript')

const approvedDevelopmentUrl = 'http://127.0.0.1:5173'
const approvedElectronImports = new Map([
  ['electron/main.cjs', ['app', 'BrowserWindow', 'dialog', 'ipcMain']],
  ['electron/preload.cjs', ['contextBridge', 'ipcRenderer']],
])
const approvedRuntimeModules = new Map([
  ['electron/main.cjs', new Set(['./mainRuntime.cjs', 'electron', 'node:fs/promises', 'node:path'])],
  ['electron/mainRuntime.cjs', new Set(['./securityPolicy.cjs', 'node:path'])],
  ['electron/preload.cjs', new Set(['electron'])],
  ['electron/securityPolicy.cjs', new Set(['node:fs', 'node:path', 'node:url'])],
])
const mainRuntimeDependencyCapabilities = new Map([
  ['app', 'electron.app'],
  ['BrowserWindow', 'electron.BrowserWindow'],
  ['dialog', 'electron.dialog'],
  ['ipcMain', 'electron.ipcMain'],
  ['fsPromises', 'node:fs/promises'],
])
const expectedPrivilegedCalls = new Map([
  ['electron/mainRuntime.cjs', new Map([
    ['BrowserWindow.getAllWindows', 1],
    ['contents.on:will-attach-webview', 1],
    ['ipcMain.handle:roster:open', 1],
    ['ipcMain.handle:roster:save', 1],
    ['session.setPermissionCheckHandler', 1],
    ['session.setPermissionRequestHandler', 1],
    ['session.webRequest.onBeforeRequest', 1],
    ['session.webRequest.onHeadersReceived', 1],
    ['window.loadFile', 1],
    ['window.loadURL', 1],
    ['window.webContents.on:will-navigate', 1],
    ['window.webContents.setWindowOpenHandler', 1],
  ])],
  ['electron/preload.cjs', new Map([
    ['contextBridge.exposeInMainWorld:lekeDesktopFiles', 1],
    ['ipcRenderer.invoke:roster:open', 1],
    ['ipcRenderer.invoke:roster:save', 1],
  ])],
])
const approvedNodeCalls = new Map([
  ['electron/main.cjs', new Set([
    'node:path.join',
  ])],
  ['electron/mainRuntime.cjs', new Set([
    'node:fs/promises.readFile',
    'node:fs/promises.writeFile',
    'node:path.basename',
    'node:path.join',
  ])],
  ['electron/securityPolicy.cjs', new Set([
    'node:fs.lstatSync',
    'node:fs.readdirSync',
    'node:fs.realpathSync',
    'node:fs.realpathSync.native',
    'node:path.isAbsolute',
    'node:path.join',
    'node:path.relative',
    'node:path.resolve',
    'node:url.fileURLToPath',
    'node:url.pathToFileURL',
  ])],
])
const approvedCapabilityReads = new Map([
  ['electron/mainRuntime.cjs', new Set([
    'electron.app.isPackaged',
    'electron.BrowserWindow.instances.length',
    'electron.BrowserWindow.instance.webContents',
    'electron.BrowserWindow.instance.webContents.session',
    'electron.BrowserWindow.instance.webContents.session.webRequest',
    'electron.IpcMainInvokeEvent.sender',
    'electron.IpcMainInvokeEvent.sender.mainFrame',
    'electron.IpcMainInvokeEvent.senderFrame',
  ])],
  ['electron/securityPolicy.cjs', new Set([
    'node:fs.realpathSync',
    'node:fs.realpathSync.native',
    'node:path.sep',
  ])],
])
const suspiciousUnboundRoots = new Set([
  'BrowserWindow',
  'contents',
  'ipcMain',
  'ipcRenderer',
  'session',
  'shell',
  'window',
])
const forbiddenPreloadModules = new Set([
  'child_process',
  'fs',
  'fs/promises',
  'node:child_process',
  'node:fs',
  'node:fs/promises',
  'node:path',
  'path',
])

function findElectronShellSourceViolations(sources) {
  const violations = []

  for (const [filename, source] of Object.entries(sources).sort(([left], [right]) => left.localeCompare(right))) {
    if (!isRuntimeShellSource(filename)) continue
    inspectRuntimeShellSource(filename, source, violations)
  }

  return [...new Set(violations)].sort()
}

function inspectRuntimeShellSource(filename, source, violations) {
  const { sourceFile, checker } = createJavaScriptProgram(filename, source)
  const reportedNodes = new Set()
  const handledMemberExpressions = new Set()
  const callCounts = new Map()
  const symbolProvenance = new Map()

  for (const diagnostic of sourceFile.parseDiagnostics) {
    const node = diagnostic.start === undefined ? sourceFile : findNodeAt(sourceFile, diagnostic.start)
    report(node, `JavaScript parse error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
  }

  seedImportedCapabilities()
  seedKnownCallbackCapabilities()
  propagateCapabilityProvenance()
  seedElectronCallbackParameters()
  propagateCapabilityProvenance()
  visit(sourceFile)
  verifyExpectedCallCounts()

  function seedImportedCapabilities() {
    walk(sourceFile, (node) => {
      if (!ts.isVariableDeclaration(node) || !node.initializer) return

      const loadedModule = getDirectRequiredModule(node.initializer, checker)
      if (loadedModule) {
        bindPattern(node.name, moduleProvenance(loadedModule))
        return
      }

      if (filename === 'electron/mainRuntime.cjs'
        && ts.isObjectBindingPattern(node.name)
        && ts.isIdentifier(node.initializer)
        && node.initializer.text === 'dependencies') {
        for (const element of node.name.elements) {
          const importedName = getBindingPropertyName(element)
          const capability = importedName && mainRuntimeDependencyCapabilities.get(importedName)
          if (capability) bindPattern(element.name, new Set([capability]))
        }
      }
    })
  }

  function seedKnownCallbackCapabilities() {
    if (filename !== 'electron/mainRuntime.cjs') return
    walk(sourceFile, (node) => {
      if (!ts.isFunctionDeclaration(node) || !node.name) return
      if (node.name.text === 'installSessionSecurity') {
        bindPattern(node.parameters[0]?.name, new Set(['electron.BrowserWindow.instance']))
      }
      if (node.name.text === 'assertTrustedIpcSender') {
        bindPattern(node.parameters[0]?.name, new Set(['electron.IpcMainInvokeEvent']))
      }
    })
  }

  function seedElectronCallbackParameters() {
    if (filename !== 'electron/mainRuntime.cjs') return
    walk(sourceFile, (node) => {
      if (!ts.isCallExpression(node)) return
      const chains = provenanceOf(node.expression)
      const eventName = getStringValue(node.arguments[0])
      const callback = node.arguments[node.arguments.length - 1]
      if (!callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) return

      if (chains.has('electron.app.on') && eventName === 'web-contents-created') {
        bindPattern(callback.parameters[0]?.name, new Set(['electron.Event']))
        bindPattern(callback.parameters[1]?.name, new Set(['electron.WebContents']))
      }
      if (chains.has('electron.BrowserWindow.instance.webContents.on') && eventName === 'will-navigate') {
        bindPattern(callback.parameters[0]?.name, new Set(['electron.Event']))
      }
      if (chains.has('electron.WebContents.on') && eventName === 'will-attach-webview') {
        bindPattern(callback.parameters[0]?.name, new Set(['electron.Event']))
      }
      if (chains.has('electron.ipcMain.handle')) {
        bindPattern(callback.parameters[0]?.name, new Set(['electron.IpcMainInvokeEvent']))
      }
    })
  }

  function propagateCapabilityProvenance() {
    let changed = true
    let passes = 0
    while (changed && passes < 20) {
      changed = false
      passes += 1
      walk(sourceFile, (node) => {
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer) {
          if (bindPattern(node.name, provenanceOf(node.initializer))) changed = true
        }
        if (ts.isBinaryExpression(node)
          && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && bindAssignmentTarget(node.left, provenanceOf(node.right))) {
          changed = true
        }
        if (ts.isForOfStatement(node)) {
          const elements = indexedProvenance(provenanceOf(node.expression))
          if (ts.isVariableDeclarationList(node.initializer)) {
            for (const declaration of node.initializer.declarations) {
              if (bindPattern(declaration.name, elements)) changed = true
            }
          } else if (bindAssignmentTarget(node.initializer, elements)) {
            changed = true
          }
        }
      })
    }
  }

  function bindPattern(pattern, provenances) {
    if (!pattern || provenances.size === 0) return false
    if (ts.isIdentifier(pattern)) return addSymbolProvenance(checker.getSymbolAtLocation(pattern), provenances)
    if (ts.isArrayBindingPattern(pattern)) {
      let changed = false
      for (const element of pattern.elements) {
        if (ts.isOmittedExpression(element)) continue
        const derived = element.dotDotDotToken
          ? transformProvenance(provenances, '$arrayRest')
          : indexedProvenance(provenances)
        if (bindPattern(element.name, derived)) changed = true
      }
      return changed
    }
    if (!ts.isObjectBindingPattern(pattern)) return false

    let changed = false
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        if (bindPattern(element.name, transformProvenance(provenances, '$objectRest'))) changed = true
        continue
      }
      const propertyName = getBindingPropertyName(element)
      if (!propertyName) continue
      const derived = appendProvenance(provenances, propertyName)
      if (bindPattern(element.name, derived)) changed = true
    }
    return changed
  }

  function bindAssignmentTarget(target, provenances) {
    if (!target || provenances.size === 0) return false
    if (ts.isParenthesizedExpression(target)) return bindAssignmentTarget(target.expression, provenances)
    if (ts.isIdentifier(target)) return addSymbolProvenance(checker.getSymbolAtLocation(target), provenances)
    if (ts.isArrayLiteralExpression(target)) {
      let changed = false
      for (const element of target.elements) {
        if (ts.isOmittedExpression(element)) continue
        if (ts.isSpreadElement(element)) {
          if (bindAssignmentTarget(element.expression, transformProvenance(provenances, '$arrayRest'))) changed = true
        } else if (bindAssignmentTarget(element, indexedProvenance(provenances))) {
          changed = true
        }
      }
      return changed
    }
    if (!ts.isObjectLiteralExpression(target)) return false

    let changed = false
    for (const property of target.properties) {
      if (ts.isSpreadAssignment(property)) {
        if (bindAssignmentTarget(property.expression, transformProvenance(provenances, '$objectRest'))) changed = true
        continue
      }
      const propertyName = getObjectAssignmentPropertyName(property)
      const destination = getObjectAssignmentDestination(property)
      if (propertyName && destination
        && bindAssignmentTarget(destination, appendProvenance(provenances, propertyName))) {
        changed = true
      }
    }
    return changed
  }

  function addSymbolProvenance(symbol, provenances) {
    if (!symbol || provenances.size === 0) return false
    const existing = symbolProvenance.get(symbol) ?? new Set()
    const oldSize = existing.size
    for (const provenance of provenances) existing.add(provenance)
    symbolProvenance.set(symbol, existing)
    return existing.size !== oldSize
  }

  function provenanceOf(node) {
    if (!node) return new Set()
    if (ts.isParenthesizedExpression(node)) return provenanceOf(node.expression)
    if (ts.isIdentifier(node)) {
      return new Set(symbolProvenance.get(checker.getSymbolAtLocation(node)) ?? [])
    }
    if (ts.isPropertyAccessExpression(node)) {
      return appendProvenance(provenanceOf(node.expression), node.name.text)
    }
    if (ts.isElementAccessExpression(node)) {
      const bases = provenanceOf(node.expression)
      if (ts.isNumericLiteral(node.argumentExpression)) return indexedProvenance(bases)
      const propertyName = getStaticElementName(node.argumentExpression)
      return propertyName ? appendProvenance(bases, propertyName) : new Set()
    }
    if (ts.isArrayLiteralExpression(node)) {
      return transformProvenance(capabilityContainerInputs(node), '$arrayContainer')
    }
    if (ts.isObjectLiteralExpression(node)) {
      return transformProvenance(capabilityContainerInputs(node), '$objectContainer')
    }
    if (ts.isNewExpression(node)) {
      return appendProvenance(provenanceOf(node.expression), 'instance')
    }
    if (ts.isCallExpression(node)) {
      const moduleName = getDirectRequiredModule(node, checker)
      if (moduleName) return moduleProvenance(moduleName)
      const conversion = getCapabilityConversionName(node.expression)
      if (conversion) {
        return transformProvenance(
          unionArgumentProvenance(node.arguments),
          `$conversion:${conversion}`,
        )
      }
      const callResults = capabilityCallResultProvenance(provenanceOf(node.expression))
      if (callResults.size > 0) return callResults
      const argumentsProvenance = unionArgumentProvenance(node.arguments)
      return argumentsProvenance.size > 0 && !isApprovedLocalCapabilityFlowCall(node)
        ? transformProvenance(argumentsProvenance, '$unreviewedCallResult')
        : new Set()
    }
    if (ts.isBinaryExpression(node)
      && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
        || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      return unionProvenance(provenanceOf(node.left), provenanceOf(node.right))
    }
    if (ts.isConditionalExpression(node)) {
      return unionProvenance(provenanceOf(node.whenTrue), provenanceOf(node.whenFalse))
    }
    return new Set()
  }

  function capabilityCallResultProvenance(callees) {
    const results = new Set()
    for (const callee of callees) {
      if (callee === 'electron.BrowserWindow.getAllWindows') {
        results.add('electron.BrowserWindow.instances')
      } else if (callee === 'electron.app.whenReady') {
        results.add('electron.Promise')
      } else if (callee === 'electron' || callee.startsWith('electron.')) {
        results.add(`${callee}.$return`)
      }
    }
    return results
  }

  function indexedProvenance(collections) {
    const results = new Set()
    for (const collection of collections) {
      results.add(collection === 'electron.BrowserWindow.instances'
        ? 'electron.BrowserWindow.instance'
        : `${collection}.$element`)
    }
    return results
  }

  function visit(node) {
    inspectCapabilityFlow(node)
    if (ts.isStringLiteralLike(node)) inspectStringLiteral(node)
    if (ts.isImportDeclaration(node)) inspectImportDeclaration(node)
    if (ts.isCallExpression(node)) inspectCallExpression(node)
    if (ts.isNewExpression(node)) inspectNewExpression(node)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) inspectMemberAccess(node)
    if (ts.isComputedPropertyName(node)) report(node, 'computed property access is forbidden in Electron runtime shell code')
    if (ts.isIdentifier(node)) inspectRestrictedIdentifier(node)
    ts.forEachChild(node, visit)
  }

  function inspectCapabilityFlow(node) {
    if (ts.isBindingElement(node) && getBindingElementPropertyName(node) === 'constructor') {
      report(node, `function constructor extraction is forbidden: ${node.getText(sourceFile)}`)
      return
    }

    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
      && isObjectAssignmentPatternProperty(node)
      && getObjectAssignmentPropertyName(node) === 'constructor') {
      report(node, `function constructor extraction is forbidden: ${node.getText(sourceFile)}`)
      return
    }

    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer) {
      inspectCapabilityBindingPattern(node.name, provenanceOf(node.initializer))
      return
    }

    if ((ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node))) {
      const contained = capabilityContainerInputs(node)
      if (contained.size > 0 && !isApprovedCapabilityContainer(node)) {
        const container = ts.isArrayLiteralExpression(node) ? 'array' : 'object'
        report(node, `unsupported capability flow through an unreviewed ${container} container; preserve the reviewed capability binding directly`)
      }
      return
    }

    if (ts.isBinaryExpression(node)
      && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && isAssignmentPattern(node.left)
      && provenanceOf(node.right).size > 0) {
      report(node.left, 'unsupported capability flow through a destructuring assignment; use a direct reviewed binding')
      return
    }

    if ((ts.isSpreadElement(node) || ts.isSpreadAssignment(node))
      && provenanceOf(node.expression).size > 0) {
      report(node, 'unsupported capability flow through spread; preserve the reviewed capability binding directly')
      return
    }

    if ((ts.isForOfStatement(node) || ts.isForInStatement(node))
      && provenanceOf(node.expression).size > 0) {
      const iteration = ts.isForOfStatement(node) ? 'for-of' : 'for-in'
      report(node.expression, `unsupported capability flow through ${iteration} iteration; use reviewed direct indexing or destructuring`)
      return
    }

    if (ts.isCallExpression(node)) {
      const conversion = getCapabilityConversionName(node.expression)
      if (conversion && unionArgumentProvenance(node.arguments).size > 0) {
        report(node, `unsupported capability flow through ${conversion} conversion; preserve the reviewed capability binding directly`)
        return
      }
      const argumentsProvenance = unionArgumentProvenance(node.arguments)
      if (argumentsProvenance.size > 0
        && provenanceOf(node.expression).size === 0
        && !isApprovedLocalCapabilityFlowCall(node)) {
        report(node, 'unsupported capability flow through an unreviewed helper call; add an exact reviewed boundary or keep the capability local')
      }
    }
  }

  function inspectCapabilityBindingPattern(pattern, provenances) {
    if (provenances.size === 0 || ts.isIdentifier(pattern)) return
    if (ts.isArrayBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        if (ts.isOmittedExpression(element)) continue
        if (element.dotDotDotToken) {
          report(element, 'unsupported capability flow through array rest binding; use direct reviewed element bindings')
        }
        inspectCapabilityBindingPattern(
          element.name,
          element.dotDotDotToken
            ? transformProvenance(provenances, '$arrayRest')
            : indexedProvenance(provenances),
        )
      }
      return
    }
    if (!ts.isObjectBindingPattern(pattern)) {
      report(pattern, 'unsupported capability flow through an unknown binding pattern')
      return
    }
    for (const element of pattern.elements) {
      if (element.dotDotDotToken) {
        report(element, 'unsupported capability flow through object rest binding; bind only explicit reviewed properties')
        inspectCapabilityBindingPattern(
          element.name,
          transformProvenance(provenances, '$objectRest'),
        )
        continue
      }
      if (!isStaticallyNamedObjectBinding(element)) {
        report(element, 'unsupported capability flow through computed or numeric object binding; bind a static reviewed property')
        continue
      }
      inspectCapabilityBindingPattern(
        element.name,
        appendProvenance(provenances, getBindingPropertyName(element)),
      )
    }
  }

  function unionArgumentProvenance(args) {
    let result = new Set()
    for (const argument of args) {
      result = unionProvenance(
        result,
        provenanceOf(ts.isSpreadElement(argument) ? argument.expression : argument),
      )
    }
    return result
  }

  function capabilityContainerInputs(node) {
    let result = new Set()
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        if (ts.isOmittedExpression(element)) continue
        result = unionProvenance(
          result,
          provenanceOf(ts.isSpreadElement(element) ? element.expression : element),
        )
      }
      return result
    }
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        result = unionProvenance(result, provenanceOf(property.expression))
      } else if (ts.isPropertyAssignment(property)) {
        result = unionProvenance(result, provenanceOf(property.initializer))
      } else if (ts.isShorthandPropertyAssignment(property)) {
        result = unionProvenance(result, provenanceOf(property.name))
      }
    }
    return result
  }

  function isApprovedCapabilityContainer(node) {
    return isApprovedMainRuntimeDependencyObject(node) || isApprovedRequestPolicyObject(node)
  }

  function isApprovedMainRuntimeDependencyObject(node) {
    if (filename !== 'electron/main.cjs'
      || !ts.isObjectLiteralExpression(node)
      || !ts.isCallExpression(node.parent)
      || node.parent.arguments[0] !== node
      || !ts.isIdentifier(node.parent.expression)
      || node.parent.expression.text !== 'createMainRuntime') return false
    return hasExactObjectProperties(node, [
      'app',
      'BrowserWindow',
      'dialog',
      'ipcMain',
      'fsPromises',
      'electronRoot',
      'appRoot',
    ])
  }

  function isApprovedRequestPolicyObject(node) {
    if (filename !== 'electron/mainRuntime.cjs'
      || !ts.isObjectLiteralExpression(node)
      || !ts.isCallExpression(node.parent)
      || node.parent.arguments[0] !== node
      || node.parent.expression.getText(sourceFile) !== 'Object.freeze') return false
    return hasExactObjectProperties(node, [
      'isPackaged',
      'distRoot',
      'devServerUrl',
      'allowedFileUrls',
    ], true)
  }

  function hasExactObjectProperties(node, expectedNames, allowConditionalSpread = false) {
    const actualNames = []
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        if (!allowConditionalSpread
          || property.expression.getText(sourceFile) !== '(allowedFileUrls ? { allowedFileUrls } : {})') return false
        actualNames.push('allowedFileUrls')
        continue
      }
      const propertyName = getObjectAssignmentPropertyName(property)
      if (!propertyName) return false
      actualNames.push(propertyName)
    }
    return sameSortedStrings(actualNames, expectedNames)
  }

  function isApprovedLocalCapabilityFlowCall(node) {
    if (filename === 'electron/main.cjs'
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'createMainRuntime'
      && node.arguments.length === 1
      && isApprovedMainRuntimeDependencyObject(node.arguments[0])) return true

    if (filename !== 'electron/mainRuntime.cjs') return false
    if (ts.isIdentifier(node.expression)
      && node.expression.text === 'installSessionSecurity'
      && node.arguments.length === 1
      && sameProvenance(provenanceOf(node.arguments[0]), ['electron.BrowserWindow.instance'])) return true
    if (ts.isIdentifier(node.expression)
      && node.expression.text === 'assertTrustedIpcSender'
      && node.arguments.length === 1
      && sameProvenance(provenanceOf(node.arguments[0]), ['electron.IpcMainInvokeEvent'])) return true
    if (ts.isIdentifier(node.expression)
      && node.expression.text === 'isAllowedRequest'
      && node.arguments.length === 2
      && sameProvenance(
        provenanceOf(node.arguments[0]),
        ['electron.IpcMainInvokeEvent.sender.getURL.$return'],
      )) return true
    if (ts.isIdentifier(node.expression)
      && node.expression.text === 'Boolean'
      && !isLocallyDeclared(checker.getSymbolAtLocation(node.expression))
      && node.arguments.length === 1
      && sameProvenance(provenanceOf(node.arguments[0]), ['electron.BrowserWindow.instance'])) return true
    if (ts.isIdentifier(node.expression)
      && node.expression.text === 'isAllowedNavigation'
      && node.arguments.length === 3
      && sameProvenance(
        provenanceOf(node.arguments[1]),
        ['electron.BrowserWindow.instance.webContents.getURL.$return'],
      )) return true
    return node.arguments.length === 1
      && ts.isObjectLiteralExpression(node.arguments[0])
      && isApprovedRequestPolicyObject(node.arguments[0])
  }

  function inspectStringLiteral(node) {
    if ((node.text.startsWith('http://') || node.text.startsWith('https://'))
      && node.text !== approvedDevelopmentUrl) {
      report(node, `remote URL literal is forbidden in Electron shell code: ${node.text}`)
    }
  }

  function inspectImportDeclaration(node) {
    const moduleName = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined
    report(node, moduleName
      ? `ES module import is not approved in Electron CommonJS shell code: ${moduleName}`
      : 'dynamic module loading is forbidden; imports must use one approved string literal')
  }

  function inspectCallExpression(node) {
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      report(node, 'dynamic module loading is forbidden; import() is not approved in Electron CommonJS shell code')
      return
    }

    if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      if (isLocallyDeclared(checker.getSymbolAtLocation(node.expression))) {
        report(node, 'module loader alias or shadowed require call is forbidden')
        return
      }
      const moduleName = node.arguments.length === 1 ? getStringValue(node.arguments[0]) : undefined
      if (moduleName === undefined) {
        report(node, 'dynamic module loading is forbidden; require must use one approved string literal')
      } else {
        inspectLoadedModule(node, moduleName)
      }
      return
    }

    if (isReflectEscape(node.expression)) {
      report(node, `${node.expression.getText(sourceFile)} is forbidden for privileged capability access`)
      markMemberChainHandled(node.expression)
      return
    }

    if (isExecutableConstructorMember(node.expression)) {
      report(node, `function constructor access is forbidden: ${node.expression.getText(sourceFile)}`)
      markMemberChainHandled(node.expression)
      return
    }

    if (ts.isElementAccessExpression(node.expression)
      && !ts.isNumericLiteral(node.expression.argumentExpression)) {
      const bases = provenanceOf(node.expression.expression)
      markMemberChainHandled(node.expression)
      if (bases.size > 0) {
        report(node, `computed capability call is forbidden: ${node.expression.getText(sourceFile)}`)
      } else {
        const root = getUnboundMemberRoot(node.expression)
        report(node, root && suspiciousUnboundRoots.has(root) && getStaticElementName(node.expression.argumentExpression)
          ? `computed privileged call is forbidden: ${node.expression.getText(sourceFile)}`
          : `computed property access is forbidden in Electron runtime shell code: ${node.expression.getText(sourceFile)}`)
      }
      return
    }

    const provenances = provenanceOf(node.expression)
    if (provenances.size > 0) {
      markMemberChainHandled(node.expression)
      if (hasComputedMember(node.expression)) {
        report(node, `computed capability call is forbidden: ${node.expression.getText(sourceFile)}`)
        return
      }
      inspectCapabilityCall(node, provenances)
      return
    }

    const root = getUnboundMemberRoot(node.expression)
    if (root && suspiciousUnboundRoots.has(root)) {
      markMemberChainHandled(node.expression)
      const memberName = getFinalMemberName(node.expression)
      if (hasComputedMember(node.expression)) {
        report(node, getStaticElementName(node.expression.argumentExpression)
          ? `computed privileged call is forbidden: ${node.expression.getText(sourceFile)}`
          : `computed property access is forbidden in Electron runtime shell code: ${node.expression.getText(sourceFile)}`)
      } else if (memberName === 'loadURL') {
        report(node, `unapproved privileged call; unapproved loadURL target: ${node.expression.getText(sourceFile)}`)
      } else if ((root === 'ipcMain' && memberName === 'handle')
        || (root === 'ipcRenderer' && memberName === 'invoke')) {
        report(node, `unapproved IPC channel or call: ${node.expression.getText(sourceFile)}`)
      } else {
        report(node, `unapproved privileged call through untracked root ${root}: ${node.expression.getText(sourceFile)}`)
      }
    }
  }

  function inspectLoadedModule(node, moduleName) {
    if (moduleName === '@electron/remote' || moduleName === 'electron/remote') {
      report(node, `remote module is forbidden: ${moduleName}`)
      return
    }
    if (!approvedRuntimeModules.get(filename)?.has(moduleName)) {
      report(node, `module is not approved for this Electron runtime file: ${moduleName}`)
    }
    if (filename === 'electron/preload.cjs' && forbiddenPreloadModules.has(moduleName)) {
      report(node, `preload must not import broad file or process module: ${moduleName}`)
    }
    if (moduleName === 'electron') inspectElectronRequire(node)
  }

  function inspectElectronRequire(node) {
    const expectedImports = approvedElectronImports.get(filename)
    const declaration = node.parent
    if (ts.isVariableDeclaration(declaration) && ts.isObjectBindingPattern(declaration.name)) {
      reportElectronBindingAliases(declaration.name)
    }
    if (!expectedImports
      || !ts.isVariableDeclaration(declaration)
      || declaration.initializer !== node
      || !ts.isObjectBindingPattern(declaration.name)) {
      report(node, 'require("electron") must use the approved direct object binding for this file')
      return
    }

    const actualImports = []
    for (const element of declaration.name.elements) {
      if (element.dotDotDotToken || element.propertyName || !ts.isIdentifier(element.name)) {
        report(element, 'aliased, computed, or rest Electron capability imports are forbidden')
        continue
      }
      actualImports.push(element.name.text)
    }
    if (!sameSortedStrings(actualImports, expectedImports)) {
      report(
        declaration.name,
        `Electron imports must be exactly ${expectedImports.join(', ')}; found ${actualImports.join(', ')}`,
      )
    }
  }

  function reportElectronBindingAliases(pattern) {
    for (const element of pattern.elements) {
      if (!element.dotDotDotToken && !element.propertyName && ts.isIdentifier(element.name)) continue
      const importedName = getBindingPropertyName(element)
      const aliasType = importedName === 'shell'
        ? 'Electron shell capability aliases'
        : importedName === 'ipcMain' || importedName === 'ipcRenderer'
          ? 'Electron IPC aliases'
          : 'Electron capability aliases'
      report(element, `${aliasType} are forbidden: ${element.getText(sourceFile)}`)
    }
  }

  function inspectNewExpression(node) {
    const provenances = provenanceOf(node.expression)
    if (provenances.size === 0) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'Function') {
        report(node, 'dynamic Function evaluation is forbidden')
      }
      return
    }
    markMemberChainHandled(node.expression)
    if (filename === 'electron/mainRuntime.cjs'
      && provenances.size === 1
      && provenances.has('electron.BrowserWindow')
      && node.arguments?.length === 1) {
      increment(callCounts, 'new BrowserWindow')
      return
    }
    report(node, `unapproved capability construction: ${[...provenances].join(' or ')}`)
  }

  function inspectCapabilityCall(node, provenances) {
    for (const provenance of provenances) {
      if (!isTrackedCapability(provenance)) continue
      const result = classifyApprovedCapabilityCall(provenance, node.arguments)
      if (!result) {
        report(node, describeUnapprovedCapabilityCall(provenance))
        continue
      }
      if (result.callKey) increment(callCounts, result.callKey)
    }
  }

  function classifyApprovedCapabilityCall(provenance, args) {
    if (provenance.startsWith('node:')) {
      return approvedNodeCalls.get(filename)?.has(provenance) ? {} : undefined
    }
    if (filename === 'electron/mainRuntime.cjs') {
      return classifyMainRuntimeCall(provenance, args)
    }
    if (filename === 'electron/preload.cjs') {
      if (provenance === 'electron.contextBridge.exposeInMainWorld'
        && args.length === 2 && getStringValue(args[0]) === 'lekeDesktopFiles') {
        return { callKey: 'contextBridge.exposeInMainWorld:lekeDesktopFiles' }
      }
      if (provenance === 'electron.ipcRenderer.invoke') {
        const channel = getStringValue(args[0])
        if ((channel === 'roster:open' && args.length === 1)
          || (channel === 'roster:save' && args.length === 2)) {
          return { callKey: `ipcRenderer.invoke:${channel}` }
        }
      }
    }
    return undefined
  }

  function classifyMainRuntimeCall(provenance, args) {
    const eventName = getStringValue(args[0])
    if (provenance === 'electron.app.on'
      && args.length === 2
      && new Set(['activate', 'web-contents-created', 'window-all-closed']).has(eventName)) return {}
    if (provenance === 'electron.app.quit' && args.length === 0) return {}
    if (provenance === 'electron.app.whenReady' && args.length === 0) return {}
    if (provenance === 'electron.Promise.then' && args.length === 1) return {}
    if (provenance === 'electron.BrowserWindow.getAllWindows' && args.length === 0) {
      return { callKey: 'BrowserWindow.getAllWindows' }
    }
    if (provenance === 'electron.BrowserWindow.instance.loadURL'
      && args.length === 1 && ts.isIdentifier(args[0]) && args[0].text === 'DEV_SERVER_URL') {
      return { callKey: 'window.loadURL' }
    }
    if (provenance === 'electron.BrowserWindow.instance.loadFile'
      && args.length === 1 && isApprovedIndexPath(args[0])) {
      return { callKey: 'window.loadFile' }
    }
    if (provenance === 'electron.BrowserWindow.instance.once'
      && args.length === 2 && eventName === 'ready-to-show') return {}
    if (provenance === 'electron.BrowserWindow.instance.on'
      && args.length === 2 && eventName === 'closed') return {}
    if (provenance === 'electron.BrowserWindow.instance.show' && args.length === 0) return {}
    if (provenance === 'electron.BrowserWindow.instance.webContents.on'
      && args.length === 2 && eventName === 'will-navigate') {
      return { callKey: 'window.webContents.on:will-navigate' }
    }
    if (provenance === 'electron.BrowserWindow.instance.webContents.setWindowOpenHandler' && args.length === 1) {
      return { callKey: 'window.webContents.setWindowOpenHandler' }
    }
    if (provenance === 'electron.BrowserWindow.instance.webContents.getURL' && args.length === 0) return {}
    if (provenance === 'electron.BrowserWindow.instance.webContents.session.setPermissionCheckHandler'
      && args.length === 1) return { callKey: 'session.setPermissionCheckHandler' }
    if (provenance === 'electron.BrowserWindow.instance.webContents.session.setPermissionRequestHandler'
      && args.length === 1) return { callKey: 'session.setPermissionRequestHandler' }
    if (provenance === 'electron.BrowserWindow.instance.webContents.session.webRequest.onBeforeRequest'
      && args.length === 1) return { callKey: 'session.webRequest.onBeforeRequest' }
    if (provenance === 'electron.BrowserWindow.instance.webContents.session.webRequest.onHeadersReceived'
      && args.length === 1) return { callKey: 'session.webRequest.onHeadersReceived' }
    if (provenance === 'electron.WebContents.on'
      && args.length === 2 && eventName === 'will-attach-webview') {
      return { callKey: 'contents.on:will-attach-webview' }
    }
    if (provenance === 'electron.Event.preventDefault' && args.length === 0) return {}
    if (provenance === 'electron.IpcMainInvokeEvent.sender.getURL' && args.length === 0) return {}
    if (provenance === 'electron.dialog.showOpenDialog' && args.length === 2) return {}
    if (provenance === 'electron.dialog.showSaveDialog' && args.length === 2) return {}
    if (provenance === 'electron.ipcMain.handle') {
      const channel = getStringValue(args[0])
      if (args.length === 2 && (channel === 'roster:open' || channel === 'roster:save')) {
        return { callKey: `ipcMain.handle:${channel}` }
      }
    }
    return undefined
  }

  function inspectMemberAccess(node) {
    if (handledMemberExpressions.has(node)) return
    if (isExecutableConstructorMember(node)) {
      report(node, `function constructor access is forbidden: ${node.getText(sourceFile)}`)
      return
    }
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) return
    if (ts.isElementAccessExpression(node.parent) && node.parent.expression === node) return
    if (ts.isCallExpression(node.parent) && node.parent.expression === node) return
    if (ts.isNewExpression(node.parent) && node.parent.expression === node) return

    if (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression)) {
      const bases = provenanceOf(node.expression)
      if (bases.size > 0) {
        report(node, `computed capability access is forbidden: ${node.getText(sourceFile)}`)
      } else {
        report(node, `computed property access is forbidden in Electron runtime shell code: ${node.getText(sourceFile)}`)
      }
      return
    }

    const provenances = provenanceOf(node)
    for (const provenance of provenances) {
      if (!isTrackedCapability(provenance)) continue
      if (!approvedCapabilityReads.get(filename)?.has(provenance)) {
        report(node, `unapproved capability member access: ${provenance}`)
      }
    }

    if (provenances.size === 0) {
      const root = getUnboundMemberRoot(node)
      if (root && suspiciousUnboundRoots.has(root)) {
        report(node, `unknown privileged member use through untracked root ${root}: ${node.getText(sourceFile)}`)
      }
    }
  }

  function inspectRestrictedIdentifier(node) {
    if (isPropertyNameIdentifier(node) || isDeclarationName(node)) return
    if (node.text === 'Boolean' && ts.isAssignmentTarget(node)) {
      report(node, 'Boolean identifier writes are forbidden in Electron runtime shell code')
      return
    }
    if (node.text === 'eval' || node.text === 'Function') {
      report(node, `dynamic ${node.text} evaluation is forbidden`)
      return
    }
    if (node.text === 'Reflect') {
      report(node, 'Reflect.get/apply capability indirection is forbidden')
      return
    }
    if (node.text === 'process') {
      report(node, filename === 'electron/preload.cjs'
        ? 'preload process access is forbidden, including process.env'
        : 'process access is not approved in Electron runtime shell code')
      return
    }
    if (node.text === 'global' || node.text === 'globalThis' || node.text === 'module') {
      if (node.text === 'module' && isApprovedModuleExportsAssignment(node)) return
      report(node, `${node.text} access is not approved in Electron runtime shell code`)
      return
    }
    if (node.text === 'require' && !isDirectRequireCallee(node)) {
      report(node, 'module loader alias or indirect require access is forbidden')
      return
    }
    if (!checker.getSymbolAtLocation(node) && suspiciousUnboundRoots.has(node.text)) {
      report(node, `unknown privileged root use: ${node.text}`)
    }
  }

  function isApprovedIndexPath(node) {
    if (!ts.isCallExpression(node) || node.arguments.length !== 2) return false
    return provenanceOf(node.expression).has('node:path.join')
      && ts.isIdentifier(node.arguments[0])
      && node.arguments[0].text === 'distRoot'
      && getStringValue(node.arguments[1]) === 'index.html'
  }

  function verifyExpectedCallCounts() {
    const expected = expectedPrivilegedCalls.get(filename)
    if (expected) {
      for (const [callKey, expectedCount] of expected) {
        const actualCount = callCounts.get(callKey) ?? 0
        if (actualCount !== expectedCount) {
          report(sourceFile, `expected privileged call ${callKey} exactly ${expectedCount} time(s); found ${actualCount}`)
        }
      }
    }
    if (filename === 'electron/mainRuntime.cjs' && (callCounts.get('new BrowserWindow') ?? 0) !== 1) {
      report(sourceFile, `expected BrowserWindow construction exactly 1 time(s); found ${callCounts.get('new BrowserWindow') ?? 0}`)
    }
  }

  function describeUnapprovedCapabilityCall(provenance) {
    if (provenance.endsWith('.loadURL')) {
      return `unapproved privileged call; unapproved loadURL target: ${provenance}`
    }
    if (provenance === 'electron.ipcMain.handle' || provenance === 'electron.ipcRenderer.invoke') {
      return `unapproved IPC channel or call: ${provenance}`
    }
    return `unapproved privileged capability call: ${provenance}`
  }

  function markMemberChainHandled(expression) {
    let current = expression
    while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      handledMemberExpressions.add(current)
      current = current.expression
    }
  }

  function report(node, message) {
    const key = `${node.pos}:${node.end}:${message}`
    if (reportedNodes.has(key)) return
    reportedNodes.add(key)
    const start = node.getStart(sourceFile, false)
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(start)
    violations.push(`${filename}:${line + 1}:${character + 1}: ${message}`)
  }
}

function createJavaScriptProgram(filename, source) {
  const options = {
    allowJs: true,
    checkJs: false,
    module: ts.ModuleKind.CommonJS,
    noLib: true,
    target: ts.ScriptTarget.Latest,
  }
  const sourceFile = ts.createSourceFile(filename, source, options.target, true, ts.ScriptKind.JS)
  const defaultHost = ts.createCompilerHost(options)
  const host = {
    ...defaultHost,
    fileExists: (candidate) => candidate === filename,
    getDefaultLibFileName: () => 'lib.d.ts',
    getSourceFile: (candidate) => candidate === filename ? sourceFile : undefined,
    readFile: (candidate) => candidate === filename ? source : undefined,
    writeFile: () => undefined,
  }
  const program = ts.createProgram([filename], options, host)
  return { sourceFile: program.getSourceFile(filename), checker: program.getTypeChecker() }
}

function moduleProvenance(moduleName) {
  if (moduleName === 'electron') return new Set(['electron'])
  if (moduleName.startsWith('node:')) return new Set([moduleName])
  return new Set()
}

function appendProvenance(provenances, member) {
  return new Set([...provenances].map((provenance) => `${provenance}.${member}`))
}

function transformProvenance(provenances, transformation) {
  return new Set([...provenances].map((provenance) => `${provenance}.${transformation}`))
}

function unionProvenance(left, right) {
  return new Set([...left, ...right])
}

function isTrackedCapability(provenance) {
  return provenance === 'electron' || provenance.startsWith('electron.') || provenance.startsWith('node:')
}

function getDirectRequiredModule(node, checker) {
  if (!ts.isCallExpression(node)
    || !ts.isIdentifier(node.expression)
    || node.expression.text !== 'require'
    || isLocallyDeclared(checker.getSymbolAtLocation(node.expression))
    || node.arguments.length !== 1) return undefined
  return getStringValue(node.arguments[0])
}

function isLocallyDeclared(symbol) {
  return Boolean(symbol?.valueDeclaration || symbol?.declarations?.length)
}

function getBindingPropertyName(element) {
  if (element.propertyName) {
    if (ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)) {
      return element.propertyName.text
    }
    return undefined
  }
  return ts.isIdentifier(element.name) ? element.name.text : undefined
}

function getBindingElementPropertyName(element) {
  return element.propertyName
    ? getStaticPropertyName(element.propertyName)
    : ts.isIdentifier(element.name) ? element.name.text : undefined
}

function isStaticallyNamedObjectBinding(element) {
  if (!element.propertyName) return ts.isIdentifier(element.name)
  return ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)
}

function isAssignmentPattern(node) {
  const target = ts.isParenthesizedExpression(node) ? node.expression : node
  return ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)
}

function isObjectAssignmentPatternProperty(node) {
  const objectLiteral = node.parent
  if (!ts.isObjectLiteralExpression(objectLiteral)) return false
  let parent = objectLiteral.parent
  if (ts.isParenthesizedExpression(parent)) parent = parent.parent
  return ts.isBinaryExpression(parent)
    && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    && (parent.left === objectLiteral
      || (ts.isParenthesizedExpression(parent.left) && parent.left.expression === objectLiteral))
}

function getObjectAssignmentPropertyName(property) {
  if (ts.isShorthandPropertyAssignment(property)) return property.name.text
  if (ts.isPropertyAssignment(property)) return getStaticPropertyName(property.name)
  return undefined
}

function getObjectAssignmentDestination(property) {
  if (ts.isShorthandPropertyAssignment(property)) return property.name
  return ts.isPropertyAssignment(property) ? property.initializer : undefined
}

function getStaticPropertyName(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text
  if (ts.isComputedPropertyName(node)) return getStaticStringExpression(node.expression)
  return undefined
}

function getCapabilityConversionName(expression) {
  if (ts.isIdentifier(expression) && expression.text === 'structuredClone') return 'structuredClone'
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) return undefined
  const root = expression.expression.text
  const member = expression.name.text
  if (root === 'Array' && member === 'from') return 'Array.from'
  if (root === 'Object' && new Set(['assign', 'entries', 'fromEntries', 'values']).has(member)) {
    return `Object.${member}`
  }
  return undefined
}

function getStaticElementName(node) {
  return ts.isStringLiteralLike(node) ? node.text : undefined
}

function isExecutableConstructorMember(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'constructor'
  return ts.isElementAccessExpression(node)
    && getStaticStringExpression(node.argumentExpression) === 'constructor'
}

function getStaticStringExpression(node) {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return getStaticStringExpression(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = getStaticStringExpression(node.left)
    const right = getStaticStringExpression(node.right)
    return left === undefined || right === undefined ? undefined : left + right
  }
  return undefined
}

function getStringValue(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined
}

function isReflectEscape(expression) {
  return ts.isPropertyAccessExpression(expression)
    && ts.isIdentifier(expression.expression)
    && expression.expression.text === 'Reflect'
    && (expression.name.text === 'get' || expression.name.text === 'apply')
}

function hasComputedMember(expression) {
  let current = expression
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    if (ts.isElementAccessExpression(current)) return true
    current = current.expression
  }
  return false
}

function getUnboundMemberRoot(expression) {
  let current = expression
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    current = current.expression
  }
  return ts.isIdentifier(current) ? current.text : undefined
}

function getFinalMemberName(expression) {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (ts.isElementAccessExpression(expression)) return getStaticElementName(expression.argumentExpression)
  return undefined
}

function isPropertyNameIdentifier(node) {
  return (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    || (ts.isPropertyAssignment(node.parent) && node.parent.name === node)
}

function isDeclarationName(node) {
  return (ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    || (ts.isParameter(node.parent) && node.parent.name === node)
    || (ts.isFunctionDeclaration(node.parent) && node.parent.name === node)
    || (ts.isBindingElement(node.parent) && node.parent.name === node)
}

function isDirectRequireCallee(node) {
  return ts.isCallExpression(node.parent) && node.parent.expression === node
}

function isApprovedModuleExportsAssignment(node) {
  const member = node.parent
  const assignment = member.parent
  return ts.isPropertyAccessExpression(member)
    && member.expression === node
    && member.name.text === 'exports'
    && ts.isBinaryExpression(assignment)
    && assignment.left === member
    && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
}

function sameSortedStrings(actual, expected) {
  return [...actual].sort().join('\u0000') === [...expected].sort().join('\u0000')
}

function sameProvenance(actual, expected) {
  return sameSortedStrings([...actual], expected)
}

function increment(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

function walk(node, visitor) {
  visitor(node)
  ts.forEachChild(node, (child) => walk(child, visitor))
}

function findNodeAt(sourceFile, position) {
  let result = sourceFile
  walk(sourceFile, (node) => {
    if (position >= node.pos && position < node.end) result = node
  })
  return result
}

function isRuntimeShellSource(filename) {
  return filename.startsWith('electron/')
    && filename.endsWith('.cjs')
    && !filename.endsWith('/shellSourcePolicy.cjs')
    && !filename.endsWith('/verifyDist.cjs')
}

module.exports = Object.freeze({ findElectronShellSourceViolations })
