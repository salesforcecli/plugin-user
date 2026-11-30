/*
 * Copyright 2026, Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Connection, Messages, User } from '@salesforce/core';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { stubPrompter, stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { assert, expect } from 'chai';
// dirty import to stub something we don't want to export from sfdx-core
import { SecureBuffer } from '../../../node_modules/@salesforce/core/lib/crypto/secureBuffer.js';
import { PasswordData, GenerateUserPasswordCommand } from '../../../src/commands/org/generate/password.js';
import { ForceUserPasswordGenerateCommand } from '../../../src/commands/force/user/password/generate.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-user', 'password.generate');

describe('org:generate:password', () => {
  const $$ = new TestContext();

  const testOrg = new MockTestOrgData();
  let queryStub: sinon.SinonStub;

  async function prepareStubs(throws = false, generatePassword = true) {
    await $$.stubAuths(testOrg);
    await $$.stubConfig({ 'target-org': testOrg.username });
    queryStub = $$.SANDBOXES.CONNECTION.stub(Connection.prototype, 'singleRecordQuery').resolves({
      Id: '0052D0000043PawWWR',
    });
    $$.SANDBOX.stub(Connection.prototype, 'getApiVersion').returns('51.0');
    if (generatePassword) {
      const secureBuffer: SecureBuffer<void> = new SecureBuffer<void>();
      secureBuffer.consume(Buffer.from('abc', 'utf8'));
      $$.SANDBOX.stub(User, 'generatePasswordUtf8').returns(secureBuffer);
    }

    if (throws) {
      $$.SANDBOX.stub(User.prototype, 'assignPassword').throws(new Error('Cannot set password for self'));
    } else {
      $$.SANDBOX.stub(User.prototype, 'assignPassword').resolves();
    }

    $$.stubAliases({ testAlias: 'testUser1@test.com' });
  }

  for (const command of [GenerateUserPasswordCommand, ForceUserPasswordGenerateCommand]) {
    describe(`${command.name} password warning`, () => {
      it('warns once about confirmation beginning 2027-04-30 in ordinary text output', async () => {
        await prepareStubs();
        const uxStubs = stubSfCommandUx($$.SANDBOX);
        const prompterStubs = stubPrompter($$.SANDBOX);

        const result = await command.run(['--on-behalf-of', 'testUser1@test.com', 'testUser2@test.com']);

        expect(result).to.deep.equal([
          { username: 'testUser1@test.com', password: 'abc' },
          { username: 'testUser2@test.com', password: 'abc' },
        ]);
        const warnings = uxStubs.warn.args
          .flat()
          .filter((warning) => typeof warning !== 'string' || !warning.includes('deprecated'));
        expect(warnings).to.have.length(1);
        expect(warnings[0]).to.include('2027-04-30');
        expect(warnings[0]).to.include('confirmation');
        expect(warnings[0]).to.include('plaintext');
        expect(warnings[0]).to.include('--no-prompt');
        expect(warnings[0]).to.include('--json');
        expect(uxStubs.log.args.flat().join('\n')).to.include('Successfully set the password "abc"');
        expect(prompterStubs.confirm.called).to.equal(false);
      });

      for (const mode of ['--no-prompt', '--json', 'SF_CONTENT_TYPE']) {
        it(`suppresses the password warning with ${mode}`, async () => {
          await prepareStubs();
          const uxStubs = stubSfCommandUx($$.SANDBOX);
          const prompterStubs = stubPrompter($$.SANDBOX);
          const originalContentType = process.env.SF_CONTENT_TYPE;
          if (mode === 'SF_CONTENT_TYPE') {
            process.env.SF_CONTENT_TYPE = 'json';
          }

          let result;
          try {
            result = await command.run(mode === 'SF_CONTENT_TYPE' ? [] : [mode]);
          } finally {
            if (originalContentType === undefined) {
              delete process.env.SF_CONTENT_TYPE;
            } else {
              process.env.SF_CONTENT_TYPE = originalContentType;
            }
          }

          expect(result).to.deep.equal({ username: testOrg.username, password: 'abc' });
          const warnings = uxStubs.warn.args.flat();
          expect(
            warnings.filter((warning) => typeof warning !== 'string' || !warning.includes('deprecated'))
          ).to.have.length(0);
          if (command === ForceUserPasswordGenerateCommand) {
            expect(warnings.some((warning) => typeof warning === 'string' && warning.includes('deprecated'))).to.equal(
              true
            );
          }
          expect(prompterStubs.confirm.called).to.equal(false);
          if (mode === '--no-prompt') {
            expect(uxStubs.log.args.flat().join('\n')).to.include('Successfully set the password "abc"');
          }
        });
      }
    });
  }

  it('should generate a new password for the user', async () => {
    await prepareStubs();
    const expected = [
      {
        username: 'testUser1@test.com',
        password: 'abc',
      },
      {
        username: 'testUser2@test.com',
        password: 'abc',
      },
    ];

    const result = await GenerateUserPasswordCommand.run([
      '--target-org',
      testOrg.username,
      '--json',
      '--on-behalf-of',
      'testUser1@test.com',
      'testUser2@test.com',
    ]);
    expect(result).to.deep.equal(expected);
    expect(queryStub.callCount).to.be.at.least(2);
  });
  it('should generate a new password for the default user', async () => {
    await prepareStubs();
    const expected = { username: testOrg.username, password: 'abc' };
    const result = await GenerateUserPasswordCommand.run(['--json']);
    expect(result).to.deep.equal(expected);
    expect(queryStub.callCount).to.be.at.least(1);
  });

  describe('--complexity handling', () => {
    const digitArray: string[] = '0123456789'.split('');
    const upperArray: string[] = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    const lowerArray: string[] = 'abcdefghijklmnopqrstuvwxyz'.split('');
    const symbolArray: string[] = '!@#$|%^&*()[]_-'.split('');

    it('when no complexity is specified, password should default to complexity 5', async () => {
      await prepareStubs(false, false);
      const result = (await GenerateUserPasswordCommand.run([
        '--target-org',
        testOrg.username,
        '--json',
      ])) as PasswordData;

      const passwordAsCharArray: string[] = result.password.split('');

      expect(passwordAsCharArray.some((c) => digitArray.includes(c))).to.equal(
        true,
        'complexity 5 passwords have digits'
      );
      expect(passwordAsCharArray.some((c) => upperArray.includes(c))).to.equal(
        true,
        'complexity 5 passwords have uppercase chars'
      );
      expect(passwordAsCharArray.some((c) => lowerArray.includes(c))).to.equal(
        true,
        'complexity 5 passwords have lowercase chars'
      );
      expect(passwordAsCharArray.some((c) => symbolArray.includes(c))).to.equal(
        true,
        'complexity 5 passwords have symbols'
      );
    });

    it('when complexity <3 is specified, throws a validation error', async () => {
      await prepareStubs(false, false);
      try {
        await GenerateUserPasswordCommand.run(['--target-org', testOrg.username, '--complexity', '2', '--json']);
        expect.fail('should have thrown an error');
      } catch (result) {
        assert(result instanceof Error);
        expect(result.message).to.include('Expected an integer greater than or equal to 3');
      }
    });

    it('when complexity >=3 is specified, complexity is used as-is', async () => {
      await prepareStubs(false, false);
      const uxStubs = stubSfCommandUx($$.SANDBOX);
      const result = (await GenerateUserPasswordCommand.run([
        '--target-org',
        testOrg.username,
        '--complexity',
        '4',
        '--json',
      ])) as PasswordData;

      const passwordAsCharArray: string[] = result.password.split('');

      expect(passwordAsCharArray.some((c) => digitArray.includes(c))).to.equal(
        false,
        'complexity 4 passwords do not have digits'
      );
      expect(passwordAsCharArray.some((c) => upperArray.includes(c))).to.equal(
        true,
        'complexity 4 passwords have uppercase chars'
      );
      expect(passwordAsCharArray.some((c) => lowerArray.includes(c))).to.equal(
        true,
        'complexity 4 passwords have lowercase chars'
      );
      expect(passwordAsCharArray.some((c) => symbolArray.includes(c))).to.equal(
        true,
        'complexity 4 passwords have symbols'
      );
      const warnCalls = uxStubs.warn.args.flat();
      expect(warnCalls).to.have.length(0, 'no password warning expected in JSON mode');
    });
  });

  describe('--length handling', () => {
    it('when no length is specified, password should default to length 20', async () => {
      await prepareStubs(false, false);
      const result = (await GenerateUserPasswordCommand.run([
        '--target-org',
        testOrg.username,
        '--json',
      ])) as PasswordData;

      expect(result.password.length).to.equal(20);
    });

    it('when length <20 is specified, throws a validation error', async () => {
      await prepareStubs(false, false);
      try {
        await GenerateUserPasswordCommand.run(['--target-org', testOrg.username, '--length', '12', '--json']);
        expect.fail('should have thrown an error');
      } catch (result) {
        assert(result instanceof Error);
        expect(result.message).to.include('Expected an integer greater than or equal to 20');
      }
    });

    it('when length >20 is specified, length is used as-is', async () => {
      await prepareStubs(false, false);
      const result = (await GenerateUserPasswordCommand.run([
        '--target-org',
        testOrg.username,
        '--length',
        '50',
        '--json',
      ])) as PasswordData;
      expect(result.password.length).to.equal(50);
    });
  });
  it('should throw the correct error with warning message', async () => {
    await prepareStubs(true);
    try {
      await GenerateUserPasswordCommand.run(['--json']);
      expect.fail('should have thrown an error');
    } catch (result) {
      assert(result instanceof Error);
      expect(result.message).to.equal(messages.getMessage('noSelfSetError'));
      expect(result.name).to.equal('NoSelfSetError');
    }
  });

  it('viewWithCommand message references org auth show-user-password', () => {
    const viewMsg = messages.getMessage('viewWithCommand', ['sf', 'testuser@example.com']);
    expect(viewMsg).to.include('org auth show-user-password');
    expect(viewMsg).to.not.include('org display user');
  });
});
