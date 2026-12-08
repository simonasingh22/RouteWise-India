import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, ShieldCheck, CreditCard, AlertCircle, Zap, ArrowLeft } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import { useAuth } from '../../context/AuthContext';
import api from '../../services/api';

const readInitialCheckout = () => {
  try {
    const raw = sessionStorage.getItem('bb_checkout_session');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export default function CheckoutPage() {
  const navigate = useNavigate();
  const { user } = useAuth();

  const [checkoutData] = useState(readInitialCheckout);
  const [timeLeft, setTimeLeft] = useState(() => {
    if (!checkoutData?.lockExpiresAt) return 600;
    return Math.max(0, Math.floor((new Date(checkoutData.lockExpiresAt).getTime() - Date.now()) / 1000));
  });
  const [submitting, setSubmitting] = useState(false);
  const [paymentCapabilities, setPaymentCapabilities] = useState({
    razorpayEnabled: false,
    simulationEnabled: import.meta.env.DEV,
  });
  const [paymentMode, setPaymentMode] = useState(import.meta.env.DEV ? 'simulation' : 'razorpay');
  const [error, setError] = useState('');
  const [reconciliationInfo, setReconciliationInfo] = useState(null);
  const [recoveringRefund, setRecoveringRefund] = useState(false);
  const paymentAttemptRef = useRef(null);

  const [passengers, setPassengers] = useState(() => {
    if (!checkoutData?.selectedSeats) return [];
    return checkoutData.selectedSeats.map((s, idx) => ({
      seatNumber: s.seatNumber,
      name: idx === 0 && user ? user.name : '',
      age: '',
      gender: 'male',
      fare: s.fare,
    }));
  });
  const [contactEmail, setContactEmail] = useState(() => user?.email || '');
  const [contactPhone, setContactPhone] = useState(() => user?.phone || '');

  useEffect(() => {
    if (!checkoutData) {
      navigate('/search', { replace: true });
    }
  }, [checkoutData, navigate]);

  useEffect(() => {
    let active = true;
    api.get('/payments/config')
      .then((res) => {
        if (!active || !res.data?.success) return;
        const caps = res.data.data;
        setPaymentCapabilities(caps);
        if (!caps.simulationEnabled) {
          setPaymentMode('razorpay');
        } else if (!caps.razorpayEnabled) {
          setPaymentMode('simulation');
        }
      })
      .catch(() => {
        // Keep safe defaults if config probe fails
      });
    return () => { active = false; };
  }, []);

  // Load Razorpay script dynamically if user chooses standard checkout
  const loadRazorpayScript = () => {
    return new Promise((resolve) => {
      if (window.Razorpay) {
        resolve(true);
        return;
      }
      const existingScript = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
      if (existingScript) {
        existingScript.addEventListener('load', () => resolve(true), { once: true });
        existingScript.addEventListener('error', () => resolve(false), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const isLockExpired = timeLeft <= 0;

  // Countdown timer effect (single interval until expiry instead of recreating every second)
  useEffect(() => {
    if (isLockExpired) return undefined;
    const timer = setInterval(() => {
      setTimeLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(timer);
  }, [isLockExpired]);

  const formatTimer = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  const handlePassengerChange = (index, field, value) => {
    const updated = [...passengers];
    updated[index][field] = value;
    setPassengers(updated);
  };

  const handleReleaseAndGoBack = async () => {
    if (!checkoutData) return;
    try {
      await api.post('/seats/release', {
        tripId: checkoutData.trip._id,
        seatNumbers: checkoutData.selectedSeats.map((s) => s.seatNumber),
      });
    } catch {
      // Best-effort release
    } finally {
      sessionStorage.removeItem('bb_checkout_session');
      sessionStorage.removeItem('bb_payment_attempt');
      paymentAttemptRef.current = null;
      navigate(`/trips/${checkoutData.trip._id}/seats`);
    }
  };

  const handleRecoverRefund = async () => {
    if (!reconciliationInfo?.bookingId) return;
    setRecoveringRefund(true);
    setError('');
    try {
      const res = await api.post(`/bookings/${reconciliationInfo.bookingId}/recover-refund`);
      if (res.data?.success) {
        setReconciliationInfo((prev) => ({
          ...prev,
          status: res.data.data.reconciliation?.status || 'resolved',
          message: res.data.message,
        }));
        sessionStorage.removeItem('bb_checkout_session');
        sessionStorage.removeItem('bb_payment_attempt');
        paymentAttemptRef.current = null;
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to process refund reconciliation right now.');
    } finally {
      setRecoveringRefund(false);
    }
  };

  const completeBooking = async ({
    bookingId,
    pnr,
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
  }) => {
    try {
      await api.post('/payments/verify', {
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        bookingId,
        isSimulation: !razorpaySignature,
      });

      const confirmRes = await api.post(`/bookings/${bookingId}/confirm`, {
        razorpayOrderId,
        razorpayPaymentId,
      });

      if (confirmRes.data?.success) {
        const confirmedBooking = confirmRes.data.data.booking;
        sessionStorage.removeItem('bb_checkout_session');
        sessionStorage.removeItem('bb_payment_attempt');
        paymentAttemptRef.current = null;
        navigate(`/booking/confirmation/${confirmedBooking._id}`);
      }
    } catch (err) {
      const status = err.response?.status;
      const msg = err.response?.data?.message || 'Booking confirmation failed. Please try again.';
      if (status === 409 && bookingId && msg.toLowerCase().includes('reconciliation')) {
        setReconciliationInfo({
          bookingId,
          pnr,
          status: 'refund_required',
          message: msg,
        });
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // Booking-first payment flow: initiate pending booking -> create payment order -> verify -> confirm
  const handlePayment = async (e) => {
    e.preventDefault();
    setError('');
    setReconciliationInfo(null);

    if (timeLeft <= 0) {
      setError('Seat reservation expired. Please return to seat selection.');
      return;
    }

    for (const p of passengers) {
      if (!p.name || p.name.trim().length < 2) {
        setError(`Please enter a valid name for passenger in seat ${p.seatNumber}.`);
        return;
      }
      if (!p.age || Number(p.age) < 1 || Number(p.age) > 120) {
        setError(`Please enter a valid age for passenger in seat ${p.seatNumber}.`);
        return;
      }
    }

    if (!contactEmail || !contactPhone || !/^[6-9]\d{9}$/.test(contactPhone.trim())) {
      setError('Please provide a valid contact email and 10-digit Indian mobile number.');
      return;
    }

    setSubmitting(true);

    try {
      const gateway = paymentMode === 'razorpay' ? 'razorpay' : 'test_simulation';
      const attemptScope = `${checkoutData.trip._id}:${passengers.map((p) => p.seatNumber).sort().join(',')}:${gateway}`;
      const storedAttempt = paymentAttemptRef.current || (() => {
        try {
          return JSON.parse(sessionStorage.getItem('bb_payment_attempt') || 'null');
        } catch {
          return null;
        }
      })();

      const reuseAttempt = storedAttempt?.scope === attemptScope && storedAttempt?.key;
      const idempotencyKey = reuseAttempt ? storedAttempt.key : window.crypto.randomUUID();
      let pendingBookingId = reuseAttempt ? storedAttempt.bookingId : null;
      let pendingPnr = reuseAttempt ? storedAttempt.pnr : null;

      if (!pendingBookingId) {
        const initRes = await api.post('/bookings/initiate', {
          tripId: checkoutData.trip._id,
          passengers,
          boardingPoint: checkoutData.selectedBoarding,
          droppingPoint: checkoutData.selectedDropping,
          contactDetails: {
            email: contactEmail.trim().toLowerCase(),
            phone: contactPhone.trim(),
          },
          idempotencyKey,
        });
        const initiatedBooking = initRes.data?.data?.booking;
        if (!initiatedBooking?._id) {
          throw new Error('Could not initialize pending booking.');
        }
        pendingBookingId = initiatedBooking._id;
        pendingPnr = initiatedBooking.pnr;
        if (initRes.data?.data?.lockExpiresAt) {
          const remaining = Math.max(
            0,
            Math.floor((new Date(initRes.data.data.lockExpiresAt).getTime() - Date.now()) / 1000)
          );
          setTimeLeft(remaining);
        }
      }

      paymentAttemptRef.current = {
        scope: attemptScope,
        gateway,
        key: idempotencyKey,
        bookingId: pendingBookingId,
        pnr: pendingPnr,
      };
      sessionStorage.setItem('bb_payment_attempt', JSON.stringify(paymentAttemptRef.current));

      const totalAmount =
        checkoutData.selectedSeats.reduce((acc, s) => acc + s.fare, 0) +
        Math.round(checkoutData.selectedSeats.reduce((acc, s) => acc + s.fare, 0) * 0.05);

      const orderRes = await api.post('/payments/create-order', {
        bookingId: pendingBookingId,
        amount: totalAmount,
        currency: 'INR',
        gateway,
        idempotencyKey,
      });

      const orderData = orderRes.data?.data;
      const orderId = orderData?.orderId;
      if (!orderId || orderData.gateway !== gateway) {
        throw new Error('Payment order could not be confirmed. Please retry.');
      }

      if (gateway === 'razorpay') {
        const razorpayKey = orderData.keyId;
        if (!razorpayKey?.startsWith('rzp_test_') || razorpayKey === 'rzp_test_placeholder') {
          throw new Error('Razorpay test checkout is not configured.');
        }
        const loaded = await loadRazorpayScript();
        if (!loaded || !window.Razorpay) {
          throw new Error('Razorpay Checkout could not be loaded. Please retry.');
        }
        const options = {
          key: razorpayKey,
          amount: orderData.amount,
          currency: 'INR',
          name: checkoutData.trip.operatorId?.name || 'BusBooking System',
          description: `Bus Booking - ${checkoutData.trip.routeId?.sourceCity} to ${checkoutData.trip.routeId?.destinationCity}`,
          order_id: orderId,
          handler: async function (response) {
            await completeBooking({
              bookingId: pendingBookingId,
              pnr: pendingPnr,
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            });
          },
          modal: {
            ondismiss: () => {
              setError('Razorpay checkout was cancelled. Your seats remain locked until the timer expires.');
              setSubmitting(false);
            },
          },
          prefill: {
            name: passengers[0]?.name || user?.name,
            email: contactEmail,
            contact: contactPhone,
          },
          theme: { color: '#2d6a4f' },
        };

        const rzp = new window.Razorpay(options);
        rzp.on('payment.failed', () => {
          setError('Razorpay did not complete this payment. You can retry checkout.');
          setSubmitting(false);
        });
        rzp.open();
        return;
      }

      // Explicit local test simulation (development/test only)
      const simulatedPaymentId = `pay_sim_${window.crypto.randomUUID()}`;
      await completeBooking({
        bookingId: pendingBookingId,
        pnr: pendingPnr,
        razorpayOrderId: orderId,
        razorpayPaymentId: simulatedPaymentId,
      });
    } catch (err) {
      const status = err.response?.status;
      if (status === 409 || status === 502) {
        sessionStorage.removeItem('bb_payment_attempt');
        paymentAttemptRef.current = null;
      }
      setError(
        err.response?.data?.message ||
          err.message ||
          'Payment verification / booking failed. Please try again.'
      );
      setSubmitting(false);
    }
  };

  if (!checkoutData) return null;

  const totalBaseFare = checkoutData.selectedSeats.reduce((acc, s) => acc + s.fare, 0);
  const gstAmount = Math.round(totalBaseFare * 0.05);
  const totalAmount = totalBaseFare + gstAmount;

  const displayError =
    error || (isLockExpired && checkoutData ? 'Seat reservation expired. Please select your seats again.' : '');

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--color-bg-primary)' }}>
      <Navbar />

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1020px' }}>
        <div style={{ marginBottom: '1rem' }}>
          <button
            type="button"
            onClick={handleReleaseAndGoBack}
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <ArrowLeft size={14} /> Change Seats
          </button>
        </div>

        {/* Countdown Timer Alert */}
        <div
          style={{
            background: timeLeft < 120 ? 'rgba(239, 68, 68, 0.15)' : 'rgba(45, 106, 79, 0.25)',
            border: '1px solid',
            borderColor: timeLeft < 120 ? 'rgba(239, 68, 68, 0.4)' : 'rgba(82, 183, 136, 0.3)',
            borderRadius: '12px',
            padding: '0.85rem 1.25rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '2rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Clock size={18} color={timeLeft < 120 ? '#f87171' : 'var(--color-accent-light)'} />
            <span style={{ fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>
              Seats locked for checkout. Please complete within:
            </span>
          </div>
          <div style={{ fontWeight: 700, fontSize: '1.1rem', color: timeLeft < 120 ? '#f87171' : 'var(--color-accent-light)' }}>
            {formatTimer(timeLeft)}
          </div>
        </div>

        {displayError && (
          <div
            role="alert"
            style={{
              background: 'rgba(239, 68, 68, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              color: '#f87171',
              borderRadius: '12px',
              padding: '0.85rem 1.25rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              marginBottom: '1.5rem',
            }}
          >
            <AlertCircle size={18} />
            <span>{displayError}</span>
          </div>
        )}

        {reconciliationInfo && (
          <div
            style={{
              background: 'rgba(201, 168, 76, 0.12)',
              border: '1px solid rgba(201, 168, 76, 0.4)',
              borderRadius: '12px',
              padding: '1rem 1.25rem',
              marginBottom: '1.5rem',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '1rem',
            }}
          >
            <div>
              <strong style={{ color: 'var(--color-accent-gold)' }}>
                Payment Linked to Reference {reconciliationInfo.pnr}
              </strong>
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                {reconciliationInfo.message}
              </p>
            </div>
            {reconciliationInfo.status === 'refund_required' && (
              <button
                type="button"
                disabled={recoveringRefund}
                onClick={handleRecoverRefund}
                className="btn btn-gold btn-sm"
              >
                {recoveringRefund ? 'Submitting...' : 'Request Refund Reconciliation'}
              </button>
            )}
          </div>
        )}

        <form onSubmit={handlePayment}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: '2rem' }} className="checkout-grid">
            {/* Left Column: Passenger & Contact Form */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
              {/* Trip Capsule */}
              <div
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '16px',
                  padding: '1.25rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <h3 style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                    {checkoutData.trip.routeId?.sourceCity} → {checkoutData.trip.routeId?.destinationCity}
                  </h3>
                  <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
                    {checkoutData.trip.operatorId?.name} • {checkoutData.trip.busId?.name}
                  </p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>Departure</span>
                  <div style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--color-accent-light)' }}>
                    {checkoutData.trip.departureTime}
                  </div>
                </div>
              </div>

              {/* Passenger Cards */}
              <div
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '16px',
                  padding: '1.5rem',
                }}
              >
                <h4 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: '1.25rem' }}>
                  Passenger Details ({passengers.length} {passengers.length === 1 ? 'Seat' : 'Seats'})
                </h4>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  {passengers.map((p, idx) => (
                    <div
                      key={p.seatNumber}
                      style={{
                        background: 'var(--color-bg-primary)',
                        border: '1px solid var(--color-border)',
                        borderRadius: '12px',
                        padding: '1.25rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-accent-light)' }}>
                          Passenger {idx + 1} • Seat {p.seatNumber}
                        </span>
                        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                          Fare: ₹{p.fare}
                        </span>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '0.75rem' }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
                            Full Name
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="John Doe"
                            value={p.name}
                            onChange={(e) => handlePassengerChange(idx, 'name', e.target.value)}
                            style={{
                              width: '100%',
                              padding: '0.55rem 0.75rem',
                              background: 'var(--color-bg-secondary)',
                              border: '1px solid var(--color-border)',
                              borderRadius: '8px',
                              color: 'var(--color-text-primary)',
                              fontSize: '0.85rem',
                              outline: 'none',
                            }}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
                            Age
                          </label>
                          <input
                            type="number"
                            required
                            min="1"
                            max="120"
                            placeholder="28"
                            value={p.age}
                            onChange={(e) => handlePassengerChange(idx, 'age', e.target.value)}
                            style={{
                              width: '100%',
                              padding: '0.55rem 0.75rem',
                              background: 'var(--color-bg-secondary)',
                              border: '1px solid var(--color-border)',
                              borderRadius: '8px',
                              color: 'var(--color-text-primary)',
                              fontSize: '0.85rem',
                              outline: 'none',
                            }}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
                            Gender
                          </label>
                          <select
                            value={p.gender}
                            onChange={(e) => handlePassengerChange(idx, 'gender', e.target.value)}
                            style={{
                              width: '100%',
                              padding: '0.55rem 0.5rem',
                              background: 'var(--color-bg-secondary)',
                              border: '1px solid var(--color-border)',
                              borderRadius: '8px',
                              color: 'var(--color-text-primary)',
                              fontSize: '0.85rem',
                              outline: 'none',
                            }}
                          >
                            <option value="male">Male</option>
                            <option value="female">Female</option>
                            <option value="other">Other</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Contact Information */}
              <div
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '16px',
                  padding: '1.5rem',
                }}
              >
                <h4 style={{ fontSize: '1.05rem', fontWeight: 600, marginBottom: '1rem' }}>
                  Contact Information
                </h4>
                <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginBottom: '1.25rem' }}>
                  Your digital PNR ticket and booking reference will be linked to this contact information.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
                      Email Address
                    </label>
                    <input
                      type="email"
                      required
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                      placeholder="name@example.com"
                      style={{
                        width: '100%',
                        padding: '0.55rem 0.75rem',
                        background: 'var(--color-bg-primary)',
                        border: '1px solid var(--color-border)',
                        borderRadius: '8px',
                        color: 'var(--color-text-primary)',
                        fontSize: '0.85rem',
                        outline: 'none',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginBottom: '0.3rem' }}>
                      Mobile Number
                    </label>
                    <input
                      type="tel"
                      required
                      pattern="[6-9][0-9]{9}"
                      value={contactPhone}
                      onChange={(e) => setContactPhone(e.target.value)}
                      placeholder="9876543210"
                      style={{
                        width: '100%',
                        padding: '0.55rem 0.75rem',
                        background: 'var(--color-bg-primary)',
                        border: '1px solid var(--color-border)',
                        borderRadius: '8px',
                        color: 'var(--color-text-primary)',
                        fontSize: '0.85rem',
                        outline: 'none',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Order Summary & Gateway Selector */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              <div
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '16px',
                  padding: '1.5rem',
                }}
              >
                <h4 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '1.25rem' }}>
                  Payment Method
                </h4>

                {/* Mode Selector */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '1.25rem' }}>
                  {paymentCapabilities.simulationEnabled && (
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.75rem',
                        padding: '0.75rem',
                        borderRadius: '10px',
                        background: paymentMode === 'simulation' ? 'rgba(45, 106, 79, 0.2)' : 'var(--color-bg-primary)',
                        border: '1px solid',
                        borderColor: paymentMode === 'simulation' ? 'var(--color-accent-light)' : 'var(--color-border)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="radio"
                        name="paymentMode"
                        value="simulation"
                        checked={paymentMode === 'simulation'}
                        onChange={() => setPaymentMode('simulation')}
                        style={{ accentColor: 'var(--color-accent)' }}
                      />
                      <div>
                        <div style={{ fontSize: '0.85rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                          <Zap size={14} color="var(--color-accent-gold)" /> Instant Test Payment
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Local dev/test mode simulation
                        </div>
                      </div>
                    </label>
                  )}

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.75rem',
                      padding: '0.75rem',
                      borderRadius: '10px',
                      background: paymentMode === 'razorpay' ? 'rgba(45, 106, 79, 0.2)' : 'var(--color-bg-primary)',
                      border: '1px solid',
                      borderColor: paymentMode === 'razorpay' ? 'var(--color-accent-light)' : 'var(--color-border)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="paymentMode"
                      value="razorpay"
                      checked={paymentMode === 'razorpay'}
                      onChange={() => setPaymentMode('razorpay')}
                      style={{ accentColor: 'var(--color-accent)' }}
                    />
                    <div>
                      <div style={{ fontSize: '0.85rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                        <CreditCard size={14} color="var(--color-accent-light)" /> Razorpay Test Gateway
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        Test mode popup (Key required)
                      </div>
                    </div>
                  </label>
                </div>

                {/* Price Breakdown */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-text-secondary)' }}>
                    <span>Base Fare ({passengers.length} seats)</span>
                    <span>₹{totalBaseFare}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-text-secondary)' }}>
                    <span>GST (5%)</span>
                    <span>₹{gstAmount}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: '1.15rem', color: 'var(--color-text-primary)', borderTop: '1px dashed var(--color-border)', paddingTop: '0.75rem' }}>
                    <span>Total Amount</span>
                    <span style={{ color: 'var(--color-accent-light)' }}>₹{totalAmount}</span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || timeLeft <= 0}
                  className="btn btn-primary"
                  style={{
                    width: '100%',
                    padding: '0.85rem',
                    fontWeight: 700,
                    fontSize: '0.95rem',
                    borderRadius: '10px',
                    cursor: submitting || timeLeft <= 0 ? 'not-allowed' : 'pointer',
                  }}
                >
                  {submitting ? 'Processing Payment...' : `Pay ₹${totalAmount} & Confirm`}
                </button>
              </div>

              {/* Security Banner */}
              <div style={{ textAlign: 'center', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                <ShieldCheck size={16} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} />
                100% Test Mode • No Real Money Charged
              </div>
            </div>
          </div>
        </form>
      </main>

      <Footer />
    </div>
  );
}
