import { Navigate, Route, Routes } from 'react-router-dom';
import AdminLayout from './components/AdminLayout';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Dashboard from './pages/Dashboard';
import EventsReal from './pages/EventsReal';
import EventEditorReal from './pages/EventEditorReal';
import Bookings from './pages/Bookings';
import BookingDetail from './pages/BookingDetail';
import AbandonedCarts from './pages/AbandonedCarts';
import { SalesCallingCarts, SalesCallingCustomers, SalesRoster, SalesDashboard, SalesIncentiveRegister, SalesCallingBookingDetail } from './pages/SalesCalling';
import Featured from './pages/Featured';
import Marketing from './pages/Marketing';
import Referrals from './pages/Referrals';
import Locations from './pages/Locations';
import CareersAdmin from './pages/CareersAdmin';
import Reels from './pages/Reels';
import Customers from './pages/Customers';
import CustomerDetail from './pages/CustomerDetail';
import Verifications from './pages/Verifications';
import VerificationDetail from './pages/VerificationDetail';
import Leads from './pages/Leads';
import SupportTickets from './pages/SupportTickets';
import Organizers from './pages/Organizers';
import OrganizerDetail from './pages/OrganizerDetail';
import AddOrganizer from './pages/AddOrganizer';
import { AddVenue, VenueDetail, Venues, VenueHostingRequests } from './pages/Venues';
import Payments from './pages/Payments';
import PayoutDetail from './pages/PayoutDetail';
import Transactions from './pages/Transactions';
import TransactionsPayeeDetail from './pages/TransactionsPayeeDetail';
import PaymentDetails from './pages/PaymentDetails';
import PromoterPayouts from './pages/PromoterPayouts';
import Promos from './pages/Promos';
import Reports from './pages/Reports';
import GstReport from './pages/GstReport';
import Analytics from './pages/Analytics';
import { Banners, Blogs, Pages } from './pages/Content';
import Categories from './pages/Categories';
import TrendingSearches from './pages/TrendingSearches';
import PushBroadcast from './pages/PushBroadcast';
import VenueTypes from './pages/VenueTypes';
import Amenities from './pages/Amenities';
import StaffRoles from './pages/StaffRoles';
import LiveMonitor from './pages/LiveMonitor';
import LiveMonitorOverview from './pages/LiveMonitorOverview';
import OrganizerEdit from './pages/OrganizerEdit';
import { EditVenue } from './pages/Venues';
import RunPayoutBatch from './pages/RunPayoutBatch';
import PromoEdit from './pages/PromoEdit';
import Profile from './pages/Profile';
import AddCustomer from './pages/AddCustomer';
import PageEdit from './pages/PageEdit';
import CategoryEdit from './pages/CategoryEdit';
import BannerEdit from './pages/BannerEdit';
import { BlogEditor, BlogCategories } from './pages/BlogEditor';
import Finance from './pages/Finance';
import Settlements from './pages/Settlements';
import SettlementDetail from './pages/SettlementDetail';
import PhonePeSettlementDetail from './pages/PhonePeSettlementDetail';
import ManualBooking from './pages/ManualBooking';
import GuestList from './pages/GuestList';
import { Lineups, LineupEdit } from './pages/Lineups';
import Reviews from './pages/Reviews';
import { Promoters, PromoterDetail } from './pages/Promoters';
import SettingsLive from './pages/SettingsLive';
import AddPromoter from './pages/AddPromoter';
import PromoterEdit from './pages/PromoterEdit';
import Testimonials from './pages/Testimonials';
import Faqs from './pages/Faqs';
import Policies from './pages/Policies';
import Menus from './pages/Menus';
import EmailTemplates from './pages/EmailTemplates';
import Invoices from './pages/Invoices';
import InvoiceDetail from './pages/InvoiceDetail';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route element={<AdminLayout />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/events" element={<EventsReal />} />
        <Route path="/events/create" element={<EventEditorReal />} />
        <Route path="/events/:id" element={<EventEditorReal />} />
        <Route path="/live-monitor" element={<LiveMonitorOverview />} />
        <Route path="/events/:id/live" element={<LiveMonitor />} />
        <Route path="/events/:id/guestlist" element={<GuestList />} />
        <Route path="/bookings" element={<Bookings />} />
        <Route path="/bookings/new" element={<ManualBooking />} />
        <Route path="/bookings/event/:eventId" element={<Bookings />} />
        <Route path="/bookings/:id" element={<BookingDetail />} />
        <Route path="/abandoned" element={<AbandonedCarts />} />
        <Route path="/sales-calling/carts" element={<SalesCallingCarts />} />
        <Route path="/sales-calling/customers" element={<SalesCallingCustomers />} />
        <Route path="/sales-calling/roster" element={<SalesRoster />} />
        <Route path="/sales-calling/dashboard" element={<SalesDashboard />} />
        <Route path="/sales-calling/payouts" element={<SalesIncentiveRegister />} />
        <Route path="/sales-calling/booking/:id" element={<SalesCallingBookingDetail />} />
        <Route path="/featured" element={<Featured />} />
        <Route path="/marketing" element={<Marketing />} />
        <Route path="/referrals" element={<Referrals />} />
        <Route path="/customers" element={<Customers />} />
        <Route path="/customers/new" element={<AddCustomer />} />
        <Route path="/customers/:id" element={<CustomerDetail />} />
        <Route path="/verifications" element={<Verifications />} />
        <Route path="/verifications/:id" element={<VerificationDetail />} />
        <Route path="/leads" element={<Leads />} />
        <Route path="/support-tickets" element={<SupportTickets />} />
        <Route path="/organizers" element={<Organizers />} />
        <Route path="/organizers/new" element={<AddOrganizer />} />
        <Route path="/organizers/:id" element={<OrganizerDetail />} />
        <Route path="/organizers/:id/edit" element={<OrganizerEdit />} />
        <Route path="/lineups" element={<Lineups />} />
        <Route path="/lineups/new" element={<LineupEdit />} />
        <Route path="/lineups/:id/edit" element={<LineupEdit />} />
        <Route path="/promoters" element={<Promoters />} />
        <Route path="/promoters/new" element={<AddPromoter />} />
        <Route path="/promoters/:id" element={<PromoterDetail />} />
        <Route path="/promoters/:id/edit" element={<PromoterEdit />} />
        <Route path="/locations" element={<Locations />} />
        <Route path="/careers" element={<CareersAdmin />} />
        <Route path="/reels" element={<Reels />} />
        <Route path="/venues" element={<Venues />} />
        <Route path="/venue-hosting" element={<VenueHostingRequests />} />
        <Route path="/venues/new" element={<AddVenue />} />
        <Route path="/venues/:id" element={<VenueDetail />} />
        <Route path="/venues/:id/edit" element={<EditVenue />} />
        <Route path="/payments" element={<Payments />} />
        <Route path="/payments/details" element={<PaymentDetails />} />
        <Route path="/payments/payee/:payeeType/:payeeId" element={<PayoutDetail />} />
        <Route path="/transactions" element={<Transactions />} />
        <Route path="/transactions/payee/:payeeType/:payeeId" element={<TransactionsPayeeDetail />} />
        <Route path="/promoter-payouts" element={<PromoterPayouts />} />
        <Route path="/payments/run" element={<RunPayoutBatch />} />
        <Route path="/promos" element={<Promos />} />
        <Route path="/promos/:code/edit" element={<PromoEdit />} />
        <Route path="/reviews" element={<Reviews />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/reports/gst" element={<GstReport />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/finance" element={<Finance />} />
        <Route path="/settlements" element={<Settlements />} />
        <Route path="/settlements/:id" element={<SettlementDetail />} />
        <Route path="/settlements/phonepe/:id" element={<PhonePeSettlementDetail />} />
        <Route path="/testimonials" element={<Testimonials />} />
        <Route path="/faqs" element={<Faqs />} />
        <Route path="/policies" element={<Policies />} />
        <Route path="/menus" element={<Menus />} />
        <Route path="/banners" element={<Banners />} />
        <Route path="/banners/new" element={<BannerEdit />} />
        <Route path="/banners/:id/edit" element={<BannerEdit />} />
        <Route path="/categories" element={<Categories />} />
        <Route path="/categories/new" element={<CategoryEdit />} />
        <Route path="/categories/:name/edit" element={<CategoryEdit />} />
        <Route path="/trending" element={<TrendingSearches />} />
        <Route path="/push-notifications" element={<PushBroadcast />} />
        <Route path="/venue-types" element={<VenueTypes />} />
        <Route path="/amenities" element={<Amenities />} />
        <Route path="/blogs" element={<Blogs />} />
        <Route path="/blogs/new" element={<BlogEditor />} />
        <Route path="/blogs/categories" element={<BlogCategories />} />
        <Route path="/blogs/:id/edit" element={<BlogEditor />} />
        <Route path="/pages" element={<Pages />} />
        <Route path="/pages/:pid/edit" element={<PageEdit />} />
        <Route path="/staff" element={<StaffRoles />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/settings" element={<SettingsLive />} />
        <Route path="/email-templates" element={<EmailTemplates />} />
        <Route path="/invoices" element={<Invoices />} />
        <Route path="/invoices/:id" element={<InvoiceDetail />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
