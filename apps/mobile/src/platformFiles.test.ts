import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Metro resolves `./Foo` to `Foo.ios.tsx` on iOS and never reads `Foo.tsx` there, while
// TypeScript only ever sees `Foo.tsx`. A value the shared file exports and the platform file
// does not — or a component whose platform override takes narrower props — passes the
// typecheck and fails at runtime on the device.

// The mobile app has no Node types; TypeScript's own file system calls stand in for `node:fs`.
const root = decodeURIComponent(new URL('.', import.meta.url).pathname);
const mobileRoot = decodeURIComponent(new URL('..', import.meta.url).pathname);
const platform = /\.(ios|android|native|web)\.tsx?$/;

function bindingNames(name: ts.BindingName, names: Set<string>) {
  if (ts.isIdentifier(name)) names.add(name.text);
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(element.name, names);
}

function valueExports(path: string) {
  const source = ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      if (!statement.exportClause) names.add(`* from ${(statement.moduleSpecifier as ts.StringLiteral).text}`);
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) if (!element.isTypeOnly) names.add(element.name.text);
      } else names.add(statement.exportClause.name.text);
      continue;
    }
    if (ts.isExportAssignment(statement)) { names.add('default'); continue; }
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) ?? [] : [];
    if (!modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue;
    if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)) continue;
    if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) { names.add('default'); continue; }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) bindingNames(declaration.name, names);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      names.add(statement.name.text);
    }
  }
  return names;
}

const pairs = ts.sys.readDirectory(root, ['.ts', '.tsx']).filter(path => platform.test(path) && !path.includes('.test.')).map(path => {
  const stem = path.replace(platform, '');
  const shared = [`${stem}.tsx`, `${stem}.ts`].find(ts.sys.fileExists);
  return { path, shared };
});

function loadChecker() {
  const configPath = `${mobileRoot}tsconfig.json`;
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, mobileRoot);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  return { program, checker: program.getTypeChecker() };
}

function acceptsSignature(
  checker: ts.TypeChecker,
  sharedSig: ts.Signature,
  sharedFile: ts.SourceFile,
  platformSig: ts.Signature,
  platformFile: ts.SourceFile,
): boolean {
  const sharedParams = sharedSig.getParameters();
  const platformParams = platformSig.getParameters();
  for (let i = 0; i < platformParams.length; i++) {
    const platformParam = platformParams[i]!;
    const sharedParam = sharedParams[i];
    if (!sharedParam) {
      const decl = platformParam.valueDeclaration;
      if (!decl || !ts.isParameter(decl) || (!decl.questionToken && !decl.initializer && !decl.dotDotDotToken)) return false;
      continue;
    }
    const sharedType = checker.getTypeOfSymbolAtLocation(sharedParam, sharedFile);
    const platformType = checker.getTypeOfSymbolAtLocation(platformParam, platformFile);
    if (!checker.isTypeAssignableTo(sharedType, platformType)) return false;
  }
  return true;
}

const { program, checker } = loadChecker();

describe('platform files', () => {
  it('finds some', () => {
    expect(pairs.length).toBeGreaterThan(0);
  });

  it.each(pairs.map(pair => [pair.path.slice(root.length), pair] as const))('%s exports every value its shared file does', (_, { path, shared }) => {
    if (!shared) return;
    const own = valueExports(path);
    expect([...valueExports(shared)].filter(name => !own.has(name))).toEqual([]);
  });

  it.each(pairs.map(pair => [pair.path.slice(root.length), pair] as const))('%s accepts every call signature its shared file does', (_, { path, shared }) => {
    if (!shared) return;
    const platformFile = program.getSourceFile(path);
    const sharedFile = program.getSourceFile(shared);
    expect(platformFile).toBeDefined();
    expect(sharedFile).toBeDefined();
    const platformModule = checker.getSymbolAtLocation(platformFile!);
    const sharedModule = checker.getSymbolAtLocation(sharedFile!);
    if (!platformModule || !sharedModule) return;
    const platformExports = new Map(checker.getExportsOfModule(platformModule).map(sym => [sym.name, sym]));
    const mismatches: string[] = [];
    for (const sym of checker.getExportsOfModule(sharedModule)) {
      const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
      if (!(target.flags & ts.SymbolFlags.Value)) continue;
      const platformSym = platformExports.get(sym.name);
      if (!platformSym) continue;
      const sharedType = checker.getTypeOfSymbolAtLocation(sym, sharedFile!);
      const sharedSigs = sharedType.getCallSignatures();
      if (!sharedSigs.length) continue;
      const platformType = checker.getTypeOfSymbolAtLocation(platformSym, platformFile!);
      if (checker.isTypeAssignableTo(platformType, sharedType)) continue;
      const platformSigs = platformType.getCallSignatures();
      const compatible = sharedSigs.every(sSig => platformSigs.some(pSig => acceptsSignature(checker, sSig, sharedFile!, pSig, platformFile!)));
      if (!compatible) {
        mismatches.push(`${sym.name}: platform ${checker.typeToString(platformType)} does not accept shared ${checker.typeToString(sharedType)}`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});
