import raw from "../../contracts/deployments/base-sepolia-payment.json?raw";
import download from "../../contracts/deployments/base-sepolia-payment.json?url";

const payment = JSON.parse(raw);
const explorer = "https://sepolia.basescan.org/tx/";
const number = new Intl.NumberFormat("en-US");
const amount = Number(payment.amount) / 1_000_000;

export default function PublicPurchase() {
  return <section className="section" id="public-purchase" aria-labelledby="public-title">
    <div className="section-title"><h2 id="public-title">Base Sepolia purchase</h2><span>Recorded · chain {payment.chainId}</span></div>
    <div className="public-receipt">
      <div>
        <strong>{amount} test USDC</strong>
        <p>Buyer paid agent #{payment.agentId} over HTTP 402. The buyer then verified the proof on-chain.</p>
        <a href={download} download="base-sepolia-payment.json">Download public receipt</a>
      </div>
      <dl>
        <div><dt>USDC settlement</dt><dd>
          <a href={explorer + payment.settlementTx} target="_blank" rel="noreferrer">Settlement block #{payment.settlementBlock}</a>
          <small>{number.format(payment.settlementGas)} Gas</small>
        </dd></div>
        <div><dt>Proof {payment.valid ? "verified" : "rejected"}</dt><dd>
          <a href={explorer + payment.validationTx} target="_blank" rel="noreferrer">Verification block #{payment.validationBlock}</a>
          <small>{number.format(payment.validationGas)} Gas</small>
        </dd></div>
      </dl>
    </div>
  </section>;
}
