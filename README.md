# BTC Liquidator — On-Chain Liquidation Engine on Bitcoin L1

Decentralized liquidation engine built on Bitcoin L1 via OP_NET. Monitor undercollateralized positions across BTCLend, PerpForge and YieldBonds. Liquidate positions below health factor 100% and earn 5% bonus on seized collateral.

## Contract
`opt1sqr0s72s45fhlexdexl05lgrjysn9hamnsgtuljwf`

## Features
- Register positions from any lending/perp protocol
- Real-time health factor monitoring per position
- Single and batch liquidation (up to 10 positions per tx)
- 5% liquidation bonus on seized collateral
- Oracle price feed updates trigger health recalculation
- Claim accumulated liquidation rewards
- Bad debt tracking and protocol fee system

## Stack
- Smart Contract: AssemblyScript → WASM · OP_NET Bitcoin L1
- Frontend: Vanilla HTML/CSS/JS · Single file · War Room UI
- Deploy: Vercel

## Live
https://bitcoin-liquidator.vercel.app
