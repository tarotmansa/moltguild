import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { Moltguild } from "../target/types/moltguild";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import { assert } from "chai";

describe("distribute_prize", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Moltguild as Program<Moltguild>;

  const authority = Keypair.generate();
  const agentA = Keypair.generate();
  const agentB = Keypair.generate();
  const agentC = Keypair.generate();

  const transfer = (to: PublicKey, lamports: number) =>
    provider.sendAndConfirm(
      new anchor.web3.Transaction().add(
        SystemProgram.transfer({
          fromPubkey: provider.wallet.publicKey,
          toPubkey: to,
          lamports,
        })
      )
    );

  const balance = (pk: PublicKey) => provider.connection.getBalance(pk);

  let guildPda: PublicKey;
  let treasuryPda: PublicKey;

  before(async () => {
    await transfer(authority.publicKey, LAMPORTS_PER_SOL);
    // Recipients must exist and be rent-exempt to receive a share.
    for (const agent of [agentA, agentB, agentC]) {
      await transfer(agent.publicKey, 0.01 * LAMPORTS_PER_SOL);
    }

    const name = "prize-guild";
    [guildPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("guild"), authority.publicKey.toBuffer(), Buffer.from(name)],
      program.programId
    );
    [treasuryPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("treasury"), guildPda.toBuffer()],
      program.programId
    );

    await program.methods
      .createGuild(name, "Prize test guild", { open: {} }, null)
      .accountsPartial({
        guild: guildPda,
        treasury: treasuryPda,
        authority: authority.publicKey,
        payer: authority.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([authority])
      .rpc();

    // 33/33/34 does not divide 1 SOL evenly, so rounding dust is left over.
    await program.methods
      .updatePrizeSplits([
        { agent: agentA.publicKey, percentage: 33 },
        { agent: agentB.publicKey, percentage: 33 },
        { agent: agentC.publicKey, percentage: 34 },
      ])
      .accountsPartial({ guild: guildPda, authority: authority.publicKey })
      .signers([authority])
      .rpc();
  });

  it("pays every split from the treasury PDA and leaves it empty", async () => {
    const prize = LAMPORTS_PER_SOL + 7;
    await transfer(treasuryPda, prize);

    const before = await Promise.all(
      [agentA, agentB, agentC].map((a) => balance(a.publicKey))
    );

    await program.methods
      .distributePrize()
      .accountsPartial({
        guild: guildPda,
        treasury: treasuryPda,
        caller: provider.wallet.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(
        [agentA, agentB, agentC].map((a) => ({
          pubkey: a.publicKey,
          isSigner: false,
          isWritable: true,
        }))
      )
      .rpc();

    const after = await Promise.all(
      [agentA, agentB, agentC].map((a) => balance(a.publicKey))
    );
    const received = after.map((b, i) => b - before[i]);

    assert.equal(received[0], Math.floor((prize * 33) / 100));
    assert.equal(received[1], Math.floor((prize * 33) / 100));
    // The last recipient also receives the rounding remainder.
    assert.equal(received[2], prize - 2 * Math.floor((prize * 33) / 100));
    assert.equal(await balance(treasuryPda), 0);
  });
});
