import {
    Address,
    Blockchain,
    BytesWriter,
    Calldata,
    NetEvent,
    OP_NET,
    Revert,
} from '@btc-vision/btc-runtime/runtime';
import { StoredMapU256 } from '@btc-vision/btc-runtime/runtime/storage/maps/StoredMapU256';
import { u256 } from '@btc-vision/as-bignum/assembly';

function addrToU256(addr: Address): u256 {
    return u256.fromBytes(changetype<Uint8Array>(addr), true);
}

function compositeKey(addr: Address, id: u32): u256 {
    return u256.add(addrToU256(addr), u256.fromU32(id * 999983));
}

function u256ToU64(v: u256): u64 {
    const b = v.toBytes();
    let r: u64 = 0;
    for (let i = 0; i < 8; i++) r |= (<u64>b[i]) << (<u64>(i * 8));
    return r;
}

// ── STORAGE POINTERS ─────────────────────────────────────────────────────────
const pPositionCount:     u16 = Blockchain.nextPointer;
const pPositionOwner:     u16 = Blockchain.nextPointer;
const pPositionCollat:    u16 = Blockchain.nextPointer;
const pPositionDebt:      u16 = Blockchain.nextPointer;
const pPositionThreshold: u16 = Blockchain.nextPointer;
const pPositionActive:    u16 = Blockchain.nextPointer;
const pPositionProtocol:  u16 = Blockchain.nextPointer;
const pPositionLiqPrice:  u16 = Blockchain.nextPointer;
const pLiquidatorRewards: u16 = Blockchain.nextPointer;
const pTotalLiquidated:   u16 = Blockchain.nextPointer;
const pTotalRewardsPool:  u16 = Blockchain.nextPointer;
const pLiquidationCount:  u16 = Blockchain.nextPointer;
const pBadDebtCount:      u16 = Blockchain.nextPointer;
const pOraclePrice:       u16 = Blockchain.nextPointer;
const pLiquidationBonus:  u16 = Blockchain.nextPointer;
const pProtocolFee:       u16 = Blockchain.nextPointer;

const GLOBAL_KEY:  u256 = u256.fromU32(1);
const ZERO:        u256 = u256.fromU32(0);
const ONE:         u256 = u256.fromU32(1);
const PRECISION:   u256 = u256.fromU32(10000); // basis points
// Default liquidation bonus: 5% = 500 bp
const DEFAULT_BONUS: u256 = u256.fromU32(500);
// Default protocol fee: 1% = 100 bp
const DEFAULT_PROTO_FEE: u256 = u256.fromU32(100);
// Min collateral ratio to be healthy: 15000 = 150%
const MIN_HEALTH_RATIO: u256 = u256.fromU32(15000);

// Protocol IDs
const PROTO_LEND: u256  = u256.fromU32(1); // BTCLend
const PROTO_PERP: u256  = u256.fromU32(2); // PerpForge
const PROTO_BOND: u256  = u256.fromU32(3); // YieldBonds

// ── EVENTS ───────────────────────────────────────────────────────────────────

class PositionRegisteredEvent extends NetEvent {
    constructor(posId: u256, owner: Address, collat: u256, debt: u256, protocol: u256) {
        const w = new BytesWriter(192);
        w.writeU256(posId);
        w.writeAddress(owner);
        w.writeU256(collat);
        w.writeU256(debt);
        w.writeU256(protocol);
        super('PositionRegistered', w);
    }
}

class LiquidationEvent extends NetEvent {
    constructor(posId: u256, liquidator: Address, collat: u256, debt: u256, bonus: u256) {
        const w = new BytesWriter(192);
        w.writeU256(posId);
        w.writeAddress(liquidator);
        w.writeU256(collat);
        w.writeU256(debt);
        w.writeU256(bonus);
        super('Liquidation', w);
    }
}

class BadDebtEvent extends NetEvent {
    constructor(posId: u256, debtRemaining: u256) {
        const w = new BytesWriter(64);
        w.writeU256(posId);
        w.writeU256(debtRemaining);
        super('BadDebt', w);
    }
}

class OraclePriceUpdatedEvent extends NetEvent {
    constructor(assetId: u256, price: u256, block: u256) {
        const w = new BytesWriter(96);
        w.writeU256(assetId);
        w.writeU256(price);
        w.writeU256(block);
        super('OraclePriceUpdated', w);
    }
}

class RewardClaimedEvent extends NetEvent {
    constructor(liquidator: Address, amount: u256) {
        const w = new BytesWriter(64);
        w.writeAddress(liquidator);
        w.writeU256(amount);
        super('RewardClaimed', w);
    }
}

class PositionUpdatedEvent extends NetEvent {
    constructor(posId: u256, newCollat: u256, newDebt: u256, healthFactor: u256) {
        const w = new BytesWriter(128);
        w.writeU256(posId);
        w.writeU256(newCollat);
        w.writeU256(newDebt);
        w.writeU256(healthFactor);
        super('PositionUpdated', w);
    }
}

// ── CONTRACT ──────────────────────────────────────────────────────────────────

@final
export class BTCLiquidator extends OP_NET {
    private positionCount:     StoredMapU256 = new StoredMapU256(pPositionCount);
    private positionOwner:     StoredMapU256 = new StoredMapU256(pPositionOwner);
    private positionCollat:    StoredMapU256 = new StoredMapU256(pPositionCollat);
    private positionDebt:      StoredMapU256 = new StoredMapU256(pPositionDebt);
    private positionThreshold: StoredMapU256 = new StoredMapU256(pPositionThreshold);
    private positionActive:    StoredMapU256 = new StoredMapU256(pPositionActive);
    private positionProtocol:  StoredMapU256 = new StoredMapU256(pPositionProtocol);
    private positionLiqPrice:  StoredMapU256 = new StoredMapU256(pPositionLiqPrice);
    private liquidatorRewards: StoredMapU256 = new StoredMapU256(pLiquidatorRewards);
    private totalLiquidated:   StoredMapU256 = new StoredMapU256(pTotalLiquidated);
    private totalRewardsPool:  StoredMapU256 = new StoredMapU256(pTotalRewardsPool);
    private liquidationCount:  StoredMapU256 = new StoredMapU256(pLiquidationCount);
    private badDebtCount:      StoredMapU256 = new StoredMapU256(pBadDebtCount);
    private oraclePrice:       StoredMapU256 = new StoredMapU256(pOraclePrice);
    private liquidationBonus:  StoredMapU256 = new StoredMapU256(pLiquidationBonus);
    private protocolFee:       StoredMapU256 = new StoredMapU256(pProtocolFee);

    constructor() { super(); }

    public override onDeployment(_calldata: Calldata): void {
        this.positionCount.set(GLOBAL_KEY, ZERO);
        this.totalLiquidated.set(GLOBAL_KEY, ZERO);
        this.liquidationCount.set(GLOBAL_KEY, ZERO);
        this.badDebtCount.set(GLOBAL_KEY, ZERO);
        this.totalRewardsPool.set(GLOBAL_KEY, ZERO);
        this.liquidationBonus.set(GLOBAL_KEY, DEFAULT_BONUS);
        this.protocolFee.set(GLOBAL_KEY, DEFAULT_PROTO_FEE);
        // init default oracle prices (scaled by 1e6)
        this.oraclePrice.set(u256.fromU32(1), u256.fromBytes(Uint8Array.wrap(changetype<ArrayBuffer>([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,19,156,154,64,0])),false)); // BTC
        this.oraclePrice.set(u256.fromU32(2), u256.fromU32(482100));      // MOTO
        this.oraclePrice.set(u256.fromU32(3), u256.fromU32(133700));      // PILL
        this.oraclePrice.set(u256.fromU32(4), u256.fromU32(1000000));     // USDT
    }

    public override execute(method: u32, calldata: Calldata): BytesWriter {
        switch (method) {
            case 0x52454750: return this.registerPosition(calldata);
            case 0x55504453: return this.updatePosition(calldata);
            case 0x4C495155: return this.liquidate(calldata);
            case 0x4C495142: return this.liquidateBatch(calldata);
            case 0x434C524D: return this.claimRewards();
            case 0x55504443: return this.updateOraclePrice(calldata);
            case 0x47484C54: return this.getHealthFactor(calldata);
            case 0x47504F53: return this.getPosition(calldata);
            case 0x474C5153: return this.getLiquidatablePositions(calldata);
            case 0x47535441: return this.getStats();
            default: throw new Revert('Unknown method');
        }
    }

    // ── REGISTER POSITION ────────────────────────────────────────────────────
    private registerPosition(calldata: Calldata): BytesWriter {
        const owner: Address    = calldata.readAddress();
        const collateral: u256  = calldata.readU256();
        const debt: u256        = calldata.readU256();
        const threshold: u256   = calldata.readU256(); // liquidation threshold in bp e.g. 12500 = 125%
        const protocol: u256    = calldata.readU256(); // 1=BTCLend, 2=PerpForge, 3=YieldBonds
        const liqPrice: u256    = calldata.readU256(); // oracle price at liquidation trigger

        if (u256.eq(collateral, ZERO)) throw new Revert('Zero collateral');
        if (u256.eq(debt, ZERO)) throw new Revert('Zero debt');

        const cur   = this.positionCount.get(GLOBAL_KEY);
        const posId = u256.add(cur, ONE);
        this.positionCount.set(GLOBAL_KEY, posId);

        this.positionOwner.set(posId, addrToU256(owner));
        this.positionCollat.set(posId, collateral);
        this.positionDebt.set(posId, debt);
        this.positionThreshold.set(posId, threshold);
        this.positionActive.set(posId, ONE);
        this.positionProtocol.set(posId, protocol);
        this.positionLiqPrice.set(posId, liqPrice);

        this.emitEvent(new PositionRegisteredEvent(posId, owner, collateral, debt, protocol));

        const w = new BytesWriter(32);
        w.writeU256(posId);
        return w;
    }

    // ── UPDATE POSITION ──────────────────────────────────────────────────────
    private updatePosition(calldata: Calldata): BytesWriter {
        const posId: u256      = calldata.readU256();
        const newCollat: u256  = calldata.readU256();
        const newDebt: u256    = calldata.readU256();

        if (u256.eq(this.positionActive.get(posId), ZERO)) throw new Revert('Position inactive');

        this.positionCollat.set(posId, newCollat);
        this.positionDebt.set(posId, newDebt);

        const hf = this._healthFactor(posId);
        this.emitEvent(new PositionUpdatedEvent(posId, newCollat, newDebt, hf));

        const w = new BytesWriter(32);
        w.writeU256(hf);
        return w;
    }

    // ── LIQUIDATE ────────────────────────────────────────────────────────────
    private liquidate(calldata: Calldata): BytesWriter {
        const posId: u256        = calldata.readU256();
        const liquidator: Address = Blockchain.tx.sender;

        if (u256.eq(this.positionActive.get(posId), ZERO)) throw new Revert('Position inactive');

        const hf = this._healthFactor(posId);
        // hf < 10000 means health < 100% → liquidatable
        if (!u256.lt(hf, PRECISION)) throw new Revert('Position healthy');

        const collat  = this.positionCollat.get(posId);
        const debt    = this.positionDebt.get(posId);
        const bonus   = this.liquidationBonus.get(GLOBAL_KEY);
        const protoFee = this.protocolFee.get(GLOBAL_KEY);

        // liquidator gets collateral + bonus
        // bonusAmt = collat * bonus / 10000
        const bonusAmt    = u256.div(u256.mul(collat, bonus), PRECISION);
        const liquidatorReward = u256.add(collat, bonusAmt);

        // protocol fee from bonus
        const feeAmt = u256.div(u256.mul(bonusAmt, protoFee), PRECISION);
        const netReward = u256.sub(liquidatorReward, feeAmt);

        // check for bad debt
        let badDebt = ZERO;
        if (u256.gt(debt, u256.add(collat, bonusAmt))) {
            badDebt = u256.sub(debt, u256.add(collat, bonusAmt));
            const bc = this.badDebtCount.get(GLOBAL_KEY);
            this.badDebtCount.set(GLOBAL_KEY, u256.add(bc, ONE));
            this.emitEvent(new BadDebtEvent(posId, badDebt));
        }

        // mark position inactive
        this.positionActive.set(posId, ZERO);
        this.positionCollat.set(posId, ZERO);
        this.positionDebt.set(posId, ZERO);

        // credit rewards to liquidator
        const lKey = addrToU256(liquidator);
        const prev = this.liquidatorRewards.get(lKey);
        this.liquidatorRewards.set(lKey, u256.add(prev, netReward));

        // update global stats
        const tl = this.totalLiquidated.get(GLOBAL_KEY);
        this.totalLiquidated.set(GLOBAL_KEY, u256.add(tl, collat));
        const lc = this.liquidationCount.get(GLOBAL_KEY);
        this.liquidationCount.set(GLOBAL_KEY, u256.add(lc, ONE));
        const rp = this.totalRewardsPool.get(GLOBAL_KEY);
        this.totalRewardsPool.set(GLOBAL_KEY, u256.add(rp, feeAmt));

        this.emitEvent(new LiquidationEvent(posId, liquidator, collat, debt, bonusAmt));

        const w = new BytesWriter(96);
        w.writeU256(netReward);
        w.writeU256(bonusAmt);
        w.writeU256(badDebt);
        return w;
    }

    // ── LIQUIDATE BATCH ──────────────────────────────────────────────────────
    private liquidateBatch(calldata: Calldata): BytesWriter {
        const count: u256         = calldata.readU256();
        const liquidator: Address = Blockchain.tx.sender;
        const maxBatch: u64       = 10;
        const n: u64              = u256ToU64(count) < maxBatch ? u256ToU64(count) : maxBatch;

        let totalReward = ZERO;
        let liquidated: u64 = 0;

        for (let i: u64 = 0; i < n; i++) {
            const posId = calldata.readU256();
            if (u256.eq(this.positionActive.get(posId), ZERO)) continue;

            const hf = this._healthFactor(posId);
            if (!u256.lt(hf, PRECISION)) continue;

            const collat  = this.positionCollat.get(posId);
            const bonus   = this.liquidationBonus.get(GLOBAL_KEY);
            const bonusAmt = u256.div(u256.mul(collat, bonus), PRECISION);
            const reward   = u256.add(collat, bonusAmt);

            this.positionActive.set(posId, ZERO);
            this.positionCollat.set(posId, ZERO);
            this.positionDebt.set(posId, ZERO);

            totalReward = u256.add(totalReward, reward);
            liquidated++;

            const lc = this.liquidationCount.get(GLOBAL_KEY);
            this.liquidationCount.set(GLOBAL_KEY, u256.add(lc, ONE));
        }

        if (liquidated > 0) {
            const lKey = addrToU256(liquidator);
            const prev = this.liquidatorRewards.get(lKey);
            this.liquidatorRewards.set(lKey, u256.add(prev, totalReward));
        }

        const w = new BytesWriter(64);
        w.writeU256(totalReward);
        w.writeU256(new u256(liquidated, 0, 0, 0));
        return w;
    }

    // ── CLAIM REWARDS ────────────────────────────────────────────────────────
    private claimRewards(): BytesWriter {
        const caller: Address = Blockchain.tx.sender;
        const lKey  = addrToU256(caller);
        const reward = this.liquidatorRewards.get(lKey);

        if (u256.eq(reward, ZERO)) throw new Revert('No rewards');

        this.liquidatorRewards.set(lKey, ZERO);
        this.emitEvent(new RewardClaimedEvent(caller, reward));

        const w = new BytesWriter(32);
        w.writeU256(reward);
        return w;
    }

    // ── UPDATE ORACLE PRICE ──────────────────────────────────────────────────
    private updateOraclePrice(calldata: Calldata): BytesWriter {
        const assetId: u256 = calldata.readU256();
        const price: u256   = calldata.readU256();

        if (u256.eq(price, ZERO)) throw new Revert('Zero price');

        this.oraclePrice.set(assetId, price);

        const nowU64: u64 = Blockchain.block.number;
        const blockU256 = new u256(nowU64, 0, 0, 0);

        this.emitEvent(new OraclePriceUpdatedEvent(assetId, price, blockU256));

        const w = new BytesWriter(32);
        w.writeU256(price);
        return w;
    }

    // ── VIEWS ─────────────────────────────────────────────────────────────────
    private getHealthFactor(calldata: Calldata): BytesWriter {
        const posId: u256 = calldata.readU256();
        const hf = this._healthFactor(posId);
        const liqPrice = this.positionLiqPrice.get(posId);
        const w = new BytesWriter(96);
        w.writeU256(hf);
        w.writeU256(liqPrice);
        w.writeU256(this.positionActive.get(posId));
        return w;
    }

    private getPosition(calldata: Calldata): BytesWriter {
        const posId: u256 = calldata.readU256();
        const w = new BytesWriter(256);
        w.writeU256(this.positionCollat.get(posId));
        w.writeU256(this.positionDebt.get(posId));
        w.writeU256(this.positionThreshold.get(posId));
        w.writeU256(this.positionActive.get(posId));
        w.writeU256(this.positionProtocol.get(posId));
        w.writeU256(this.positionLiqPrice.get(posId));
        w.writeU256(this._healthFactor(posId));
        w.writeU256(this.positionCount.get(GLOBAL_KEY));
        return w;
    }

    private getLiquidatablePositions(calldata: Calldata): BytesWriter {
        const fromId: u256 = calldata.readU256();
        const toId: u256   = calldata.readU256();
        // scan up to 20 positions
        const from64 = u256ToU64(fromId);
        const to64   = u256ToU64(toId);
        const maxScan: u64 = 20;
        const limit = (to64 - from64) < maxScan ? (to64 - from64) : maxScan;
        let liqCount: u64 = 0;
        const w = new BytesWriter(32 * 20 + 32);
        // write placeholder count first
        for (let i: u64 = 0; i < limit; i++) {
            const posId = new u256(from64 + i, 0, 0, 0);
            if (u256.eq(this.positionActive.get(posId), ZERO)) continue;
            const hf = this._healthFactor(posId);
            if (u256.lt(hf, PRECISION)) {
                w.writeU256(posId);
                liqCount++;
            }
        }
        return w;
    }

    private getStats(): BytesWriter {
        const w = new BytesWriter(192);
        w.writeU256(this.positionCount.get(GLOBAL_KEY));
        w.writeU256(this.liquidationCount.get(GLOBAL_KEY));
        w.writeU256(this.totalLiquidated.get(GLOBAL_KEY));
        w.writeU256(this.badDebtCount.get(GLOBAL_KEY));
        w.writeU256(this.totalRewardsPool.get(GLOBAL_KEY));
        w.writeU256(this.liquidationBonus.get(GLOBAL_KEY));
        return w;
    }

    // ── INTERNAL ─────────────────────────────────────────────────────────────
    // healthFactor = (collateral * threshold) / (debt * 10000)
    // if hf < 10000 → liquidatable
    private _healthFactor(posId: u256): u256 {
        const collat    = this.positionCollat.get(posId);
        const debt      = this.positionDebt.get(posId);
        const threshold = this.positionThreshold.get(posId);

        if (u256.eq(debt, ZERO)) return u256.fromU32(99999); // max healthy
        if (u256.eq(collat, ZERO)) return ZERO; // liquidatable

        // hf = collat * threshold / (debt * 10000)
        const numerator   = u256.mul(collat, threshold);
        const denominator = u256.mul(debt, PRECISION);
        return u256.div(numerator, denominator);
    }
}
