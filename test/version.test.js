import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('versions and names match', () => {
    const pkg = JSON.parse(read('package.json'));
    const server = JSON.parse(read('server.json'));

    assert.equal(server.version, pkg.version);
    assert.equal(server.packages[0].version, pkg.version);
    assert.equal(server.name, pkg.mcpName);
    assert.ok(read('src/server.js').includes(`version: '${pkg.version}'`));
});
