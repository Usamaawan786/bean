import { useEffect, useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowLeft, ShoppingCart, Plus, Minus, Trash2, Receipt, Settings, CreditCard, Banknote, Package, TrendingDown, BarChart3, ListTodo, Users, Gift, Loader2, Shield, Percent, ClipboardList, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import ProductManager from "@/components/admin/ProductManager";
import BillGenerator from "@/components/admin/BillGenerator";
import LaunchDiscountPanel from "@/components/shared/LaunchDiscountPanel";
import OpenTicketsPanel from "@/components/admin/pos/OpenTicketsPanel";
import DeliveryOrdersPanel, { useDeliveryBoard } from "@/components/admin/pos/DeliveryOrdersPanel";
import { startDeliveryChimeLoop, unlockDeliveryChime } from "@/lib/deliveryChime";
import ReceiptLookup from "@/components/admin/pos/ReceiptLookup";
import SalesHistoryTab from "@/components/admin/pos/SalesHistoryTab";
import RedemptionVerifier from "@/components/admin/pos/RedemptionVerifier";
import ScreenShareGate from "@/components/admin/pos/ScreenShareGate";
import ModifierPickerSheet from "@/components/admin/pos/ModifierPickerSheet";
import ItemDiscountSheet from "@/components/admin/pos/ItemDiscountSheet";
import POSCategoryNav from "@/components/admin/pos/POSCategoryNav";
import ShiftGate from "@/components/admin/pos/ShiftGate";
import ShiftPanel from "@/components/admin/pos/ShiftPanel";
import ShiftHistoryTab from "@/components/admin/pos/ShiftHistoryTab";
import ShiftReportView from "@/components/admin/pos/ShiftReportView";
import DiscountsReportTab from "@/components/admin/pos/DiscountsReportTab";
import CashChangeCalculator from "@/components/admin/pos/CashChangeCalculator";
import CustomerProfilePanel from "@/components/admin/pos/CustomerProfilePanel";
import { SlidersHorizontal } from "lucide-react";
import { buildKitchenOrder, syncTicketKitchenOrder } from "@/lib/kitchenOrderUtils";
import { PKR_PER_POINT } from "@/lib/loyaltyConfig";
import { generateTicketNumber, aggregateItemsToCart, diffCartAgainstBaseline } from "@/lib/openTicketUtils";

export default function AdminPOS() {
  const [user, setUser] = useState(null);
  const [cart, setCart] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [customerInfo, setCustomerInfo] = useState({ name: "", phone: "" });
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [showBill, setShowBill] = useState(false);
  const [generatedBill, setGeneratedBill] = useState(null);
  const [completing, setCompleting] = useState(false);
  const completingRef = useRef(false);
  const [orderType, setOrderType] = useState("dine_in"); // "dine_in" | "takeaway"
  const [counter, setCounter] = useState("counter_1");
  const [tableNumber, setTableNumber] = useState(null); // dine-in table 1-15
  const [discountPct, setDiscountPct] = useState(0); // percentage discount 0-100
  const [discountInput, setDiscountInput] = useState(""); // local string for the custom input field
  const [activeTab, setActiveTab] = useState("pos");
  const [activeTicket, setActiveTicket] = useState(null); // OpenTicket being resumed, if any
  const [ticketBaseline, setTicketBaseline] = useState([]); // cart snapshot at last save/load
  const [ticketKitchenOrder, setTicketKitchenOrder] = useState(null); // linked KDS record
  const [savingTicket, setSavingTicket] = useState(false);
  const [modifierPickerItem, setModifierPickerItem] = useState(null);
  const [discountPickerItem, setDiscountPickerItem] = useState(null);
  const [viewingClosedShift, setViewingClosedShift] = useState(null);
  const [cashReceived, setCashReceived] = useState(""); // cash change calculator input
  const queryClient = useQueryClient();

  useEffect(() => {
    const loadUser = async () => {
      const u = await base44.auth.me();
      if (!["admin", "super_admin", "manager", "cashier"].includes(u?.role)) {
        window.location.href = "/StaffPortal";
        return;
      }
      setUser(u);
    };
    loadUser();
  }, []);

  // Safety net: if a cashier somehow lands on a sales-revealing tab, bounce them back to POS.
  // This guards against stale state or direct tab selection before the role check hides the trigger.
  useEffect(() => {
    if (!user) return;
    const restrictedForCashier = ["shift-history", "sales-history"];
    const isCashier = !["admin", "super_admin", "manager"].includes(user?.role);
    if (isCashier && restrictedForCashier.includes(activeTab)) {
      setActiveTab("pos");
    }
  }, [user, activeTab]);

  // Delivery orders waiting for the cashier (drives the tab badge; same cache as the Delivery tab)
  const { data: deliveryBoard } = useDeliveryBoard(!!user);
  const deliveryPending = (deliveryBoard?.orders || []).filter((o) => o.status === "pending").length;

  // Slow chime on every POS screen while any delivery order is waiting; stops once accepted or rejected
  useEffect(() => {
    const unlock = () => unlockDeliveryChime();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, []);
  useEffect(() => {
    if (deliveryPending > 0) return startDeliveryChimeLoop(3200);
  }, [deliveryPending > 0]);

  const { data: products = [] } = useQuery({
    queryKey: ["store-products-admin"],
    queryFn: () => base44.entities.StoreProduct.list(),
    enabled: !!user
  });

  const { data: activeShift = null } = useQuery({
    queryKey: ["active-shift"],
    queryFn: async () => {
      const shifts = await base44.entities.Shift.filter({ status: "open" }, "-opened_at", 1);
      return shifts[0] || null;
    },
    enabled: !!user
  });

  // Live points multiplier for POS display (backend recomputes authoritatively on save)
  const { data: campaigns = [] } = useQuery({
    queryKey: ["points-campaigns-pos"],
    queryFn: () => base44.entities.PointsCampaign.list("-created_date", 100),
    enabled: !!user,
    refetchInterval: 30000,
  });
  const { data: rewardSettingsList = [] } = useQuery({
    queryKey: ["pos-reward-settings"],
    queryFn: () => base44.entities.RewardSettings.list("-created_date", 1),
    enabled: !!user,
  });
  const pkrPerPointSetting = rewardSettingsList[0]?.pkr_per_point || PKR_PER_POINT;
  const liveMultiplier = (() => {
    const now = new Date();
    let m = 1;
    for (const c of campaigns) {
      if (!c.is_active || !c.multiplier || c.multiplier <= 1) continue;
      const start = c.start_at ? new Date(c.start_at) : null;
      const end = c.end_at ? new Date(c.end_at) : null;
      if (start && now < start) continue;
      if (end && now > end) continue;
      if (c.multiplier > m) m = c.multiplier;
    }
    return m;
  })();

  // Identify a customer at the POS by phone/name and load their saved recipes,
  // so cart items matching a saved customization show a hint badge.
  const { data: identifiedRecipes = [] } = useQuery({
    queryKey: ["pos-identified-recipes", customerInfo.phone, customerInfo.name],
    queryFn: async () => {
      const phone = customerInfo.phone.trim();
      const name = customerInfo.name.trim();
      if (!phone && !name) return [];
      const all = await base44.entities.Customer.list("-created_date", 500);
      const match = all.find(c =>
        (phone && (c.phone || "") === phone) ||
        (name && (c.display_name || "").toLowerCase() === name.toLowerCase())
      );
      if (!match) return [];
      const recipes = await base44.entities.CustomerProductRecipe.filter({ customer_email: match.user_email });
      return recipes;
    },
    enabled: !!(customerInfo.phone.trim() || customerInfo.name.trim()) && !!user
  });
  const savedRecipeProductIds = new Set(identifiedRecipes.map(r => r.product_id));

  const filteredProducts = products.filter(p => 
    p.is_available && p.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const addToCart = (product) => {
    const existing = cart.find(item => item.id === product.id);
    if (existing) {
      setCart(cart.map(item => 
        item.id === product.id 
          ? { ...item, quantity: item.quantity + 1 }
          : item
      ));
    } else {
      setCart([...cart, { ...product, quantity: 1, item_discount_pct: 0 }]);
    }
  };

  const updateQuantity = (productId, change) => {
    setCart(cart.map(item => {
      if (item.id === productId) {
        const newQty = item.quantity + change;
        return newQty > 0 ? { ...item, quantity: newQty } : item;
      }
      return item;
    }).filter(item => item.quantity > 0));
  };

  const removeFromCart = (productId) => {
    setCart(cart.filter(item => item.id !== productId));
  };

  const updateItemModifiers = (productId, modifierIds) => {
    setCart(cart.map(item => item.id === productId ? { ...item, selected_modifiers: modifierIds } : item));
  };

  const updateItemDiscount = (productId, pct) => {
    setCart(cart.map(item => item.id === productId ? { ...item, item_discount_pct: Math.min(100, Math.max(0, Number(pct) || 0)) } : item));
  };

  const effectivePrice = (item) => item.price * (1 - (item.item_discount_pct || 0) / 100);
  const grossSubtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const subtotal = cart.reduce((sum, item) => sum + effectivePrice(item) * item.quantity, 0);
  const discountAmount = subtotal * (discountPct / 100);
  const discountedSubtotal = subtotal - discountAmount;
  const taxRate = paymentMethod === "Foodpanda" ? 0 : (paymentMethod === "Card" ? 0.08 : 0.16); // Foodpanda = no tax; 8% Card, 16% Cash
  const tax = discountedSubtotal * taxRate;
  const total = discountedSubtotal + tax;

  const completeSale = async () => {
    if (!activeShift) {
      toast.error("Open a shift before taking sales");
      return;
    }
    if (paymentMethod === "Complimentary" && !["admin", "manager", "super_admin"].includes(user?.role)) {
      toast.error("Complimentary sales require manager or admin approval");
      return;
    }
    // Ref guard blocks a second tap that lands before the state re-render
    // propagates (< 16ms) — state-only guards let both taps through.
    if (completingRef.current) return;
    completingRef.current = true;
    setCompleting(true);
    try {
      // Short, dynamic reward code: compact base36 timestamp + random suffix (~10 chars),
      // still unique per millisecond + disambiguator for same-ms sales.
      const qrCodeId = "B" + Date.now().toString(36).slice(-6).toUpperCase() + Math.random().toString(36).substring(2, 5).toUpperCase();

      // Points preview from live queries (backend recomputes authoritatively in saveSale)
      const pkrPerPoint = pkrPerPointSetting;
      const basePoints = Math.floor(discountedSubtotal / pkrPerPoint);
      const pointsToAward = basePoints * liveMultiplier; // preview; backend overrides
      const qrExpiresAt = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(); // 3 hours

      // Use backend function (service role) to guarantee save
      const saveResp = await base44.functions.invoke('saveSale', {
        saleData: {
          customer_name: customerInfo.name || null,
          customer_phone: customerInfo.phone || null,
          items: cart.map(item => ({
            product_id: item.id,
            product_name: item.name,
            quantity: item.quantity,
            price: item.price,
            item_discount_pct: item.item_discount_pct || 0,
            selected_modifiers: item.selected_modifiers || []
          })),
          subtotal: discountedSubtotal,
          original_subtotal: grossSubtotal,
          discount_pct: discountPct,
          discount_amount: discountAmount,
          tax,
          total_amount: total,
          payment_method: paymentMethod,
          qr_code_id: qrCodeId,
          is_scanned: false,
          points_awarded: pointsToAward,
          qr_expires_at: qrExpiresAt,
          order_type: orderType,
          counter,
          table_number: tableNumber || null,
          shift_id: activeShift.id
        }
      });
      if (!saveResp.data?.success) {
        throw new Error(saveResp.data?.error || 'Failed to save sale');
      }

      // Backend auto-generates sequential bill number (A1, A2, ...)
      const billNumber = saveResp.data.sale.bill_number;
      const saleId = saveResp.data.sale.id;

      // Track analytics regardless of what happens next
      try {
        base44.analytics.track({
          eventName: 'pos_sale_completed',
          properties: {
            total_amount: Math.round(total),
            subtotal: Math.round(subtotal),
            tax: Math.round(tax),
            items_count: cart.reduce((s, i) => s + i.quantity, 0),
            payment_method: paymentMethod,
            points_awarded: pointsToAward,
          }
        });
      } catch (e) { /* analytics failure should not block sale */ }

      // Send order to kitchen display system (skip if already sent progressively via open ticket)
      if (!activeTicket) {
        try {
          const kitchenOrder = buildKitchenOrder({
            cart,
            customerInfo,
            billNumber,
            orderType,
            counter,
            total,
            paymentMethod
          });
          try {
            await base44.entities.KitchenOrder.create({ ...kitchenOrder, items_added_at: new Date().toISOString() });
          } catch (firstErr) {
            // One automatic retry before warning the cashier.
            await base44.entities.KitchenOrder.create({ ...kitchenOrder, items_added_at: new Date().toISOString() });
          }
        } catch (e) {
          // The sale itself is saved, but the kitchen never received it. Tell the cashier loudly.
          toast.error(`Sale ${billNumber} saved, but it did NOT reach the kitchen screen. Tell the kitchen about this order manually.`, { duration: 15000 });
        }
      } else if (ticketKitchenOrder) {
        try {
          // Settled on the server (server clock): links the bill, and if this ticket's
          // kitchen order has already dropped off the KDS (no activity for 6h) it is closed
          // as completed, so paying an old ticket never sends its food to the kitchen again.
          const resp = await base44.functions.invoke("kitchenTicket", {
            action: "settle",
            kitchen_order_id: ticketKitchenOrder.id,
            bill_number: billNumber,
            payment_method: paymentMethod,
            customer_name: paymentMethod === "Foodpanda"
              ? (customerInfo.name ? `Foodpanda — ${customerInfo.name}` : "Foodpanda")
              : undefined
          });
          if (!resp?.data?.success) throw new Error(resp?.data?.error || "settle failed");
        } catch (e) {
          toast.error(`Sale ${billNumber} saved, but the kitchen ticket could not be linked to the bill. The kitchen order itself is unaffected.`, { duration: 10000 });
        }
      }

      // Resolve the open ticket into this sale
      if (activeTicket) {
        try {
          await base44.entities.OpenTicket.update(activeTicket.id, { status: "Paid", sale_bill_number: billNumber });
        } catch (e) { /* ticket resolution failure should not block sale */ }
      }

      const bill = {
        items: cart,
        customerInfo,
        subtotal: discountedSubtotal,
        originalSubtotal: subtotal,
        discountPct,
        discountAmount,
        tax,
        total,
        paymentMethod,
        billNumber,
        saleId,
        qrCodeId,
        pointsToAward: saveResp.data.sale.points_awarded ?? pointsToAward,
        pointsMultiplier: saveResp.data.sale.points_multiplier ?? 1,
        date: new Date().toISOString(),
        tableNumber
      };
      setGeneratedBill(bill);
      setShowBill(true);
    } catch (err) {
      toast.error("Failed to complete sale: " + (err?.message || "Unknown error"));
    } finally {
      completingRef.current = false;
      setCompleting(false);
    }
  };

  const clearCart = () => {
    setCart([]);
    setCustomerInfo({ name: "", phone: "" });
    setPaymentMethod("Cash");
    setOrderType("dine_in");
    setTableNumber(null);
    setDiscountPct(0);
    setDiscountInput("");
    setCashReceived("");
    setShowBill(false);
    setGeneratedBill(null);
    setActiveTicket(null);
    setTicketBaseline([]);
    setTicketKitchenOrder(null);
  };

  const handleResumeTicket = async (ticket) => {
    try {
      const items = await base44.entities.OpenTicketItem.filter({ ticket_id: ticket.id });
      const aggregated = aggregateItemsToCart(items, products);
      setCart(aggregated);
      setTicketBaseline(aggregated);
      setCustomerInfo({ name: ticket.customer_name || "", phone: ticket.customer_phone || "" });
      setOrderType(ticket.order_type || "dine_in");
      setCounter(ticket.counter || "counter_1");
      setTableNumber(ticket.table_number || null);
      setActiveTicket(ticket);
      const kOrders = await base44.entities.KitchenOrder.filter({ bill_number: ticket.ticket_number });
      setTicketKitchenOrder(kOrders?.[0] || null);
      setActiveTab("pos");
    } catch (err) {
      toast.error("Failed to load ticket: " + (err?.message || "Unknown error"));
    }
  };

  const handleSaveOpenTicket = async () => {
    if (cart.length === 0) {
      toast.error("Add items to the cart first");
      return;
    }
    if (savingTicket) return;
    setSavingTicket(true);
    try {
      if (!activeTicket) {
        const ticketNumber = generateTicketNumber();
        const ticket = await base44.entities.OpenTicket.create({
          ticket_number: ticketNumber,
          customer_name: customerInfo.name || "",
          customer_phone: customerInfo.phone || "",
          order_type: orderType,
          counter,
          table_number: tableNumber || null,
          status: "Open",
          opened_by: user.email,
          opened_by_name: user.full_name || "",
          total_estimate: total
        });
        await base44.entities.OpenTicketItem.bulkCreate(cart.map(item => ({
          ticket_id: ticket.id,
          product_id: item.id,
          product_name: item.name,
          price: item.price,
          quantity: item.quantity,
          status: "Pending",
          added_by: user.email,
          added_by_name: user.full_name || ""
        })));
        try {
          await syncTicketKitchenOrder({
            base44, ticketNumber, deltaItems: cart, products,
            orderType, counter, customerName: customerInfo.name, existingOrder: null
          });
        } catch (e) {
          toast.error(`Ticket ${ticketNumber} saved, but it did NOT reach the kitchen screen. Tell the kitchen manually.`, { duration: 15000 });
        }
        toast.success(`Ticket ${ticketNumber} saved`);
      } else {
        const { increases, decreases } = diffCartAgainstBaseline(cart, ticketBaseline);
        if (increases.length > 0) {
          await base44.entities.OpenTicketItem.bulkCreate(increases.map(item => ({
            ticket_id: activeTicket.id,
            product_id: item.id,
            product_name: item.name,
            price: item.price,
            quantity: item.quantity,
            status: "Pending",
            added_by: user.email,
            added_by_name: user.full_name || ""
          })));
        }
        for (const dec of decreases) {
          const rows = await base44.entities.OpenTicketItem.filter({ ticket_id: activeTicket.id, product_id: dec.id });
          let remaining = dec.quantity;
          for (const row of rows.filter(r => r.status !== "Voided")) {
            if (remaining <= 0) break;
            await base44.entities.OpenTicketItem.update(row.id, { status: "Voided" });
            remaining -= row.quantity;
          }
        }
        await base44.entities.OpenTicket.update(activeTicket.id, {
          customer_name: customerInfo.name || "",
          customer_phone: customerInfo.phone || "",
          order_type: orderType,
          counter,
          table_number: tableNumber || null,
          total_estimate: total
        });
        if (increases.length > 0) {
          try {
            const updated = await syncTicketKitchenOrder({
              base44, ticketNumber: activeTicket.ticket_number, deltaItems: increases, products,
              orderType, counter, customerName: customerInfo.name, existingOrder: ticketKitchenOrder
            });
            setTicketKitchenOrder(updated);
          } catch (e) {
            toast.error(`Ticket ${activeTicket.ticket_number} updated, but the new items did NOT reach the kitchen screen. Tell the kitchen manually.`, { duration: 15000 });
          }
        }
        toast.success(`Ticket ${activeTicket.ticket_number} updated`);
      }
      clearCart();
      queryClient.invalidateQueries({ queryKey: ["open-tickets"] });
    } catch (err) {
      toast.error("Failed to save ticket: " + (err?.message || "Unknown error"));
    } finally {
      setSavingTicket(false);
    }
  };

  const canManageProducts = ["admin", "super_admin", "manager"].includes(user?.role);
  // Shift reports & sales history reveal sales totals — managers/admins only, never cashiers
  const canViewSalesReports = ["admin", "super_admin", "manager"].includes(user?.role);
  // Discounts report is a sensitive audit — admins only (never managers or cashiers)
  const canViewDiscountsReport = ["admin", "super_admin"].includes(user?.role);

  if (!user) return null;

  return (
    <ScreenShareGate user={user}>
    <div className="min-h-screen bg-[#F5F1ED]">
      {/* Header */}
      <div className="bg-gradient-to-br from-[#8B7355] to-[#6B5744] text-white sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-5 pt-6 pb-4">
          <Link 
            to={createPageUrl("Home")}
            className="inline-flex items-center gap-1 text-[#D4C4B0] text-sm mb-4 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </Link>
          
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold">Admin POS</h1>
              <p className="text-[#E8DED8] text-sm">In-Store Point of Sale</p>
            </div>
            <div className="flex gap-2">
              <Link to={createPageUrl("AdminDashboard")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <BarChart3 className="h-4 w-4 mr-2" />
                  Analytics
                </Button>
              </Link>
              <Link to={createPageUrl("AdminInventory")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <Package className="h-4 w-4 mr-2" />
                  Inventory
                </Button>
              </Link>
              <Link to={createPageUrl("AdminExpenses")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <TrendingDown className="h-4 w-4 mr-2" />
                  Expenses
                </Button>
              </Link>
              <Link to={createPageUrl("AdminTasks")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <ListTodo className="h-4 w-4 mr-2" />
                  Tasks
                </Button>
              </Link>
              <Link to={createPageUrl("AdminReferrals")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <Users className="h-4 w-4 mr-2" />
                  Referrals
                </Button>
              </Link>
              <Link to={createPageUrl("AdminRedemptions")}>
                <Button variant="outline" className="bg-white/10 text-white border-white/20 hover:bg-white/20">
                  <Gift className="h-4 w-4 mr-2" />
                  Redemptions
                </Button>
              </Link>
              {["admin", "super_admin"].includes(user?.role) && (
                <Link to="/AdminStaffScrutiny">
                  <Button variant="outline" className="bg-red-500/20 text-red-200 border-red-400/30 hover:bg-red-500/30">
                    <Shield className="h-4 w-4 mr-2" />
                    Scrutiny
                  </Button>
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-5 py-6 pb-24">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="bg-white border border-[#E8DED8]">
            <TabsTrigger value="pos">POS</TabsTrigger>
            <TabsTrigger value="shift">Shift</TabsTrigger>
            <TabsTrigger value="delivery">
              🛵 Delivery
              {deliveryPending > 0 && (
                <span className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold animate-pulse">{deliveryPending}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="open-tickets">Open Tickets</TabsTrigger>
            <TabsTrigger value="customers">Customers</TabsTrigger>
            <TabsTrigger value="receipts">Receipt Lookup</TabsTrigger>
            <TabsTrigger value="launch-discount">Soft-Launch 10%</TabsTrigger>
            {canViewSalesReports && (
              <TabsTrigger value="sales-history">Sales History</TabsTrigger>
            )}
            {canViewSalesReports && (
              <TabsTrigger value="shift-history">Shift Reports</TabsTrigger>
            )}
            {canViewDiscountsReport && (
              <TabsTrigger value="discounts-report">Discounts Report</TabsTrigger>
            )}
            <TabsTrigger value="redemptions">Reward Redemptions</TabsTrigger>
            {canManageProducts && <TabsTrigger value="products">Product Management</TabsTrigger>}
          </TabsList>

          <TabsContent value="pos" className="space-y-6">
            {!activeShift ? (
              <ShiftGate user={user} onOpened={() => queryClient.invalidateQueries({ queryKey: ["active-shift"] })} />
            ) : (
            <div className="grid lg:grid-cols-3 gap-6">
              <POSCategoryNav onAddToCart={addToCart} />

              {/* Cart Section */}
              <div className="bg-white rounded-3xl border border-[#E8DED8] p-6 h-fit sticky top-24">
                <div className="flex items-center gap-2 mb-4">
                  <ShoppingCart className="h-5 w-5 text-[#8B7355]" />
                  <h2 className="font-semibold text-[#5C4A3A]">Current Sale</h2>
                </div>

                {activeTicket && (
                  <div className="mb-4 px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-xs font-medium flex items-center justify-between">
                    <span>Editing Ticket {activeTicket.ticket_number}</span>
                    <button onClick={clearCart} className="underline">Cancel</button>
                  </div>
                )}

                {/* Order Type */}
                <div className="mb-4">
                  <label className="text-sm font-medium text-[#5C4A3A] mb-2 block">Order Type</label>
                  <div className="grid grid-cols-2 gap-2 mb-2">
                    <button type="button" onClick={() => setOrderType("dine_in")}
                      className={`flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-sm font-medium ${orderType === "dine_in" ? "border-[#8B7355] bg-[#F5EBE8] text-[#5C4A3A]" : "border-[#E8DED8] bg-white text-[#8B7355]"}`}>
                      🪑 Dine In
                    </button>
                    <button type="button" onClick={() => { setOrderType("takeaway"); setTableNumber(null); }}
                      className={`flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 transition-all text-sm font-medium ${orderType === "takeaway" ? "border-orange-500 bg-orange-50 text-orange-700" : "border-[#E8DED8] bg-white text-[#8B7355]"}`}>
                      🛍 Takeaway
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setCounter("counter_1")}
                      className={`px-3 py-2 rounded-xl border text-xs font-medium transition-all ${counter === "counter_1" ? "border-[#8B7355] bg-[#F5EBE8] text-[#5C4A3A]" : "border-[#E8DED8] bg-white text-[#8B7355]"}`}>
                      Counter 1
                    </button>
                    <button type="button" onClick={() => setCounter("counter_2")}
                      className={`px-3 py-2 rounded-xl border text-xs font-medium transition-all ${counter === "counter_2" ? "border-[#8B7355] bg-[#F5EBE8] text-[#5C4A3A]" : "border-[#E8DED8] bg-white text-[#8B7355]"}`}>
                      Counter 2
                    </button>
                  </div>

                  {/* Table Number (dine-in only) */}
                  {orderType === "dine_in" && (
                    <div className="mt-3">
                      <label className="text-sm font-medium text-[#5C4A3A] mb-2 block">Table Number</label>
                      <div className="grid grid-cols-5 gap-1.5">
                        {Array.from({ length: 15 }, (_, i) => i + 1).map(n => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setTableNumber(tableNumber === n ? null : n)}
                            className={`py-2 rounded-lg border text-xs font-semibold transition-all ${tableNumber === n ? "border-[#8B7355] bg-[#8B7355] text-white" : "border-[#E8DED8] bg-white text-[#8B7355] hover:border-[#C9B8A6]"}`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Customer Info */}
                <div className="space-y-2 mb-4">
                  <Input
                    placeholder="Customer Name (Optional)"
                    value={customerInfo.name}
                    onChange={(e) => setCustomerInfo({ ...customerInfo, name: e.target.value })}
                    className="text-sm border-[#E8DED8]"
                  />
                  <Input
                    placeholder="Phone Number (Optional)"
                    value={customerInfo.phone}
                    onChange={(e) => setCustomerInfo({ ...customerInfo, phone: e.target.value })}
                    className="text-sm border-[#E8DED8]"
                  />
                </div>

                {/* Payment Method */}
                <div className="mb-4">
                  <label className="text-sm font-medium text-[#5C4A3A] mb-2 block">Payment Method</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("Cash")}
                      className={`flex flex-col items-center justify-center gap-1 px-2 py-3 rounded-xl border-2 transition-all ${
                        paymentMethod === "Cash"
                          ? "border-[#8B7355] bg-[#F5EBE8] text-[#5C4A3A]"
                          : "border-[#E8DED8] bg-white text-[#8B7355]"
                      }`}
                    >
                      <Banknote className="h-4 w-4" />
                      <span className="text-xs font-medium">Cash</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("Card")}
                      className={`flex flex-col items-center justify-center gap-1 px-2 py-3 rounded-xl border-2 transition-all ${
                        paymentMethod === "Card"
                          ? "border-[#8B7355] bg-[#F5EBE8] text-[#5C4A3A]"
                          : "border-[#E8DED8] bg-white text-[#8B7355]"
                      }`}
                    >
                      <CreditCard className="h-4 w-4" />
                      <span className="text-xs font-medium">Card</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod("Foodpanda")}
                      className={`flex flex-col items-center justify-center gap-1 px-2 py-3 rounded-xl border-2 transition-all ${
                        paymentMethod === "Foodpanda"
                          ? "border-pink-500 bg-pink-50 text-pink-700"
                          : "border-[#E8DED8] bg-white text-[#8B7355]"
                      }`}
                    >
                      <span className="text-base leading-none">🐼</span>
                      <span className="text-xs font-medium">Foodpanda</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { if (["admin", "manager", "super_admin"].includes(user?.role)) setPaymentMethod("Complimentary"); }}
                      disabled={!["admin", "manager", "super_admin"].includes(user?.role)}
                      title={!["admin", "manager", "super_admin"].includes(user?.role) ? "Manager or admin only" : undefined}
                      className={`flex flex-col items-center justify-center gap-1 px-2 py-3 rounded-xl border-2 transition-all ${
                        paymentMethod === "Complimentary"
                          ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                          : "border-[#E8DED8] bg-white text-[#8B7355] disabled:opacity-40 disabled:cursor-not-allowed"
                      }`}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span className="text-xs font-medium">Complimentary</span>
                    </button>
                  </div>
                  <p className="text-xs text-[#8B7355] mt-1">
                    {paymentMethod === "Complimentary" ? "No charge — item value recorded for reporting" : paymentMethod === "Foodpanda" ? "No tax — third-party delivery order" : `GST: ${paymentMethod === "Card" ? "8%" : "16%"}`}
                  </p>
                </div>

                {/* Cart Items */}
                <div className="space-y-2 max-h-64 overflow-y-auto mb-4">
                  {cart.length === 0 ? (
                    <p className="text-[#8B7355] text-sm text-center py-8">No items in cart</p>
                  ) : (
                    cart.map(item => (
                      <div key={item.id} className="bg-[#F5EBE8] rounded-xl p-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDiscountPickerItem(item)}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="flex items-center gap-2">
                              <p className="font-medium text-[#5C4A3A] text-sm truncate">{item.name}</p>
                              {(item.item_discount_pct || 0) > 0 && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">-{item.item_discount_pct}%</span>
                              )}
                              {savedRecipeProductIds.has(item.id) && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold leading-none" title="Customer has a saved recipe for this product">
                                  ★ saved recipe
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 mt-0.5">
                              {(item.item_discount_pct || 0) > 0 ? (
                                <>
                                  <span className="text-xs text-[#C9B8A6] line-through">PKR {item.price}</span>
                                  <span className="text-xs text-[#5C4A3A] font-medium">PKR {effectivePrice(item).toFixed(0)}</span>
                                </>
                              ) : (
                                <span className="text-xs text-[#8B7355]">PKR {item.price}</span>
                              )}
                            </div>
                          </button>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => updateQuantity(item.id, -1)}
                              className="w-6 h-6 rounded-full bg-white flex items-center justify-center"
                            >
                              <Minus className="h-3 w-3 text-[#8B7355]" />
                            </button>
                            <span className="w-8 text-center text-sm font-medium text-[#5C4A3A]">{item.quantity}</span>
                            <button
                              onClick={() => updateQuantity(item.id, 1)}
                              className="w-6 h-6 rounded-full bg-white flex items-center justify-center"
                            >
                              <Plus className="h-3 w-3 text-[#8B7355]" />
                            </button>
                          </div>
                          <button
                            onClick={() => removeFromCart(item.id)}
                            className="text-red-500 hover:text-red-700"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="mt-2 flex items-center gap-3">
                          <button
                            onClick={() => setModifierPickerItem(item)}
                            className="flex items-center gap-1 text-xs text-[#8B7355] hover:text-[#5C4A3A]"
                          >
                            <SlidersHorizontal className="h-3 w-3" />
                            {item.selected_modifiers?.length ? `${item.selected_modifiers.length} modifier(s)` : "Add modifiers"}
                          </button>
                          <button
                            onClick={() => setDiscountPickerItem(item)}
                            className="flex items-center gap-1 text-xs text-[#8B7355] hover:text-[#5C4A3A]"
                          >
                            <Percent className="h-3 w-3" />
                            {(item.item_discount_pct || 0) > 0 ? `Item -${item.item_discount_pct}%` : "Item discount"}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Totals */}
                {cart.length > 0 && (
                  <>
                    {/* Discount */}
                    <div className="mb-3">
                      <label className="text-sm font-medium text-[#5C4A3A] mb-2 block flex items-center gap-1">
                        <TrendingDown className="h-4 w-4 text-red-500" /> Discount %
                      </label>
                      <div className="flex gap-2 flex-wrap">
                        {[0, 5, 10, 15, 20, 50].map(pct => (
                          <button key={pct} type="button" onClick={() => setDiscountPct(pct)}
                            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all ${discountPct === pct ? "border-red-400 bg-red-50 text-red-700" : "border-[#E8DED8] bg-white text-[#8B7355]"}`}>
                            {pct === 0 ? "None" : `${pct}%`}
                          </button>
                        ))}
                        <input type="number" min="0" max="100" value={discountInput}
                          onChange={e => setDiscountInput(e.target.value)}
                          onBlur={() => {
                            const n = Math.min(100, Math.max(0, Number(discountInput)));
                            setDiscountPct(Number.isFinite(n) ? n : 0);
                            setDiscountInput("");
                          }}
                          onKeyDown={e => {
                            if (e.key === "Enter") {
                              const n = Math.min(100, Math.max(0, Number(discountInput)));
                              setDiscountPct(Number.isFinite(n) ? n : 0);
                              setDiscountInput("");
                              e.target.blur();
                            }
                          }}
                          placeholder="Custom"
                          className="w-20 border border-[#E8DED8] rounded-xl px-2 py-1.5 text-xs text-center focus:outline-none focus:ring-2 focus:ring-[#8B7355]/30" />
                      </div>
                    </div>

                  <div className="space-y-2 border-t border-[#E8DED8] pt-4 mb-4">
                      <div className="flex justify-between text-sm">
                        <span className="text-[#8B7355]">Subtotal</span>
                        <span className="text-[#5C4A3A] font-medium">PKR {subtotal.toFixed(2)}</span>
                      </div>
                      {discountPct > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-red-500">Discount ({discountPct}%)</span>
                          <span className="text-red-500 font-medium">- PKR {discountAmount.toFixed(2)}</span>
                        </div>
                      )}
                      {paymentMethod !== "Foodpanda" && (
                      <div className="flex justify-between text-sm">
                        <span className="text-[#8B7355]">GST ({paymentMethod === "Card" ? "8%" : "16%"})</span>
                        <span className="text-[#5C4A3A] font-medium">PKR {tax.toFixed(2)}</span>
                      </div>
                      )}
                      <div className="flex justify-between text-lg font-bold border-t border-[#E8DED8] pt-2">
                        <span className="text-[#5C4A3A]">Total</span>
                        <span className="text-[#5C4A3A]">PKR {total.toFixed(2)}</span>
                      </div>
                      {paymentMethod !== "Complimentary" && paymentMethod !== "Foodpanda" && (
                        <div className="flex justify-between items-center text-sm pt-1">
                          <span className="text-[#8B7355] flex items-center gap-1.5">
                            Reward Points
                            {liveMultiplier > 1 && (
                              <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                                {liveMultiplier}× BONUS
                              </span>
                            )}
                          </span>
                          <span className="text-[#5C4A3A] font-bold">
                            {Math.max(0, Math.floor(discountedSubtotal / (pkrPerPointSetting || 100)) * liveMultiplier)} pts
                          </span>
                        </div>
                      )}
                      {paymentMethod === "Complimentary" && (
                        <p className="text-xs text-indigo-600 font-medium text-center pt-1">Complimentary — Total charged: PKR 0.00</p>
                      )}
                      {paymentMethod === "Foodpanda" && (
                        <p className="text-xs text-pink-600 font-medium text-center pt-1">Foodpanda — No tax applied, prices as-is</p>
                      )}
                    </div>

                    {paymentMethod === "Cash" && (
                      <CashChangeCalculator total={total} cashReceived={cashReceived} onChange={setCashReceived} />
                    )}

                    <div className="space-y-2">
                      <Button
                        onClick={completeSale}
                        disabled={completing}
                        className="w-full bg-[#8B7355] hover:bg-[#6B5744] rounded-xl"
                      >
                        {completing ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Receipt className="h-4 w-4 mr-2" />}
                        {completing ? "Processing..." : "Complete Sale & Print Bill"}
                      </Button>
                      <Button
                        onClick={handleSaveOpenTicket}
                        disabled={savingTicket}
                        variant="outline"
                        className="w-full rounded-xl border-[#8B7355] text-[#8B7355]"
                      >
                        {savingTicket ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ClipboardList className="h-4 w-4 mr-2" />}
                        {activeTicket ? `Update Ticket ${activeTicket.ticket_number}` : "Save as Open Ticket"}
                      </Button>
                      <Button
                        onClick={clearCart}
                        variant="outline"
                        className="w-full rounded-xl border-[#E8DED8]"
                      >
                        Clear Cart
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </div>
            )}
          </TabsContent>

          <TabsContent value="shift">
            <ShiftPanel
              shift={activeShift}
              user={user}
              onClosed={(closedShift) => {
                queryClient.invalidateQueries({ queryKey: ["active-shift"] });
                queryClient.invalidateQueries({ queryKey: ["all-shifts"] });
                setViewingClosedShift(closedShift);
              }}
            />
          </TabsContent>

          <TabsContent value="delivery">
            {activeShift ? (
              <DeliveryOrdersPanel />
            ) : (
              <ShiftGate user={user} onOpened={() => queryClient.invalidateQueries({ queryKey: ["active-shift"] })} />
            )}
          </TabsContent>

          <TabsContent value="open-tickets">
            <OpenTicketsPanel user={user} onResume={handleResumeTicket} />
          </TabsContent>

          <TabsContent value="customers">
            <CustomerProfilePanel products={products} />
          </TabsContent>

          <TabsContent value="receipts">
            <ReceiptLookup />
          </TabsContent>

          <TabsContent value="launch-discount">
            <LaunchDiscountPanel />
          </TabsContent>

          {canViewSalesReports && (
            <TabsContent value="sales-history">
              <SalesHistoryTab />
            </TabsContent>
          )}

          {canViewSalesReports && (
            <TabsContent value="shift-history">
              <ShiftHistoryTab />
            </TabsContent>
          )}

          {canViewDiscountsReport && (
            <TabsContent value="discounts-report">
              <DiscountsReportTab />
            </TabsContent>
          )}

          <TabsContent value="redemptions">
            <RedemptionVerifier />
          </TabsContent>

          {canManageProducts && (
            <TabsContent value="products">
              <div className="bg-white rounded-2xl border border-[#E8DED8] p-8 text-center">
                <Package className="h-12 w-12 text-[#C9B8A6] mx-auto mb-3" />
                <h3 className="font-semibold text-[#5C4A3A] mb-2">Catalog Management</h3>
                <p className="text-sm text-[#8B7355] mb-4">Manage your menu categories, items, recipes, and modifiers in the Inventory Engine</p>
                <Link to={createPageUrl("AdminInventory")}>
                  <Button className="bg-[#8B7355] hover:bg-[#6B5744]"><Package className="h-4 w-4 mr-2" /> Open Catalog Manager</Button>
                </Link>
              </div>
            </TabsContent>
          )}
        </Tabs>
      </div>

      {/* Item Discount Picker */}
      <ItemDiscountSheet
        open={!!discountPickerItem}
        onOpenChange={(open) => { if (!open) setDiscountPickerItem(null); }}
        item={discountPickerItem}
        onApply={updateItemDiscount}
      />

      {/* Modifier Picker */}
      <ModifierPickerSheet
        open={!!modifierPickerItem}
        onOpenChange={(open) => { if (!open) setModifierPickerItem(null); }}
        product={modifierPickerItem}
        selectedIds={modifierPickerItem?.selected_modifiers || []}
        onChange={(ids) => {
          updateItemModifiers(modifierPickerItem.id, ids);
          setModifierPickerItem(item => item ? { ...item, selected_modifiers: ids } : item);
        }}
      />

      {/* Bill Generator Dialog */}
      {showBill && generatedBill && (
        <BillGenerator
          bill={generatedBill}
          onClose={clearCart}
        />
      )}

      {/* Shift Report (auto-shown after close, or from Shift Reports tab) — cashiers cannot view */}
      {viewingClosedShift && canViewSalesReports && (
        <ShiftReportView shift={viewingClosedShift} onClose={() => setViewingClosedShift(null)} />
      )}
    </div>
    </ScreenShareGate>
  );
}