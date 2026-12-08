import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const mobile = fileURLToPath(new URL('../../../', import.meta.url));
const iconField = /^(icon|symbol|systemImage|.*(?:Icon|Symbol|_ICON|_SYMBOL)(?:Name)?)$/;

function sourceFile(path: string) {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
}

function readMapping() {
  const ui = sourceFile(join(mobile, 'src/ui.tsx'));
  const map = new Map<string, string>();
  for (const statement of ui.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (name.getText(ui) !== 'material' || !initializer || !ts.isObjectLiteralExpression(initializer)) continue;
      for (const property of initializer.properties) {
        if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.name) && ts.isStringLiteral(property.initializer)) {
          map.set(property.name.text, property.initializer.text);
        }
      }
    }
  }
  return map;
}

it('maps app icons and indirect SF Symbol references to glyphs in the bundled Material Symbols font', () => {
  const mapping = readMapping();
  // Android draws icons by ligature in Material Symbols Rounded; its codepoints file lists every name it has.
  const codepoints = readFileSync(join(mobile, 'assets/fonts/MaterialSymbolsRounded.codepoints'), 'utf8');
  const material = new Set(codepoints.split('\n').map(line => line.split(' ')[0]).filter(Boolean));
  expect(mapping.size).toBeGreaterThan(0);
  expect([...mapping].filter(([, icon]) => !material.has(icon))).toEqual([]);
  expect([...mapping].filter(([, icon]) => icon === 'music_note')).toEqual([['music.note', 'music_note']]);

  // Many Icon calls take a prop supplied by a button, a menu item or an exported constant.
  // Scan those positions as well as dotted SF names returned by helpers such as deviceIcon.
  const appleTypes = readFileSync(require.resolve('sf-symbols-typescript/dist/index.d.ts'), 'utf8');
  const apple = new Set(Array.from(appleTypes.matchAll(/["']([\w.]+)["']/g), match => match[1]));
  const missing = new Set<string>();
  for (const directory of ['src', 'app']) {
    const root = join(mobile, directory);
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
      const source = sourceFile(join(root, file));
      const check = (name: string) => {
        if (!mapping.has(name)) missing.add(`${directory}/${file}: ${name}`);
      };
      const readIcon = (node: ts.Node | undefined): void => {
        if (!node) return;
        if (ts.isStringLiteralLike(node) && node.text) check(node.text);
        else if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) readIcon(node.expression);
        else if (ts.isConditionalExpression(node)) {
          readIcon(node.whenTrue);
          readIcon(node.whenFalse);
        } else if (ts.isBinaryExpression(node)) {
          if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
            readIcon(node.left);
            readIcon(node.right);
          } else if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) readIcon(node.right);
        }
      };
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteralLike(node) && node.text.includes('.') && apple.has(node.text)) check(node.text);
        if (ts.isJsxAttribute(node)) {
          const property = node.name.getText(source);
          if (iconField.test(property) || (property === 'name' && node.parent.parent.tagName.getText(source) === 'Icon')) {
            readIcon(node.initializer);
          }
        } else if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
          const name = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : '';
          if (iconField.test(name)) readIcon(node.initializer);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  expect([...missing].sort()).toEqual([]);
});
