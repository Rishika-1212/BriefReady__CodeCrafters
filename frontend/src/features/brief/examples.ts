export const EXAMPLE_REQUEST = `hey! so we're a small shoe brand called StrideCo and want to sell online. need a modern e-commerce website, something like Nike's site but cheaper lol. should be fast and user friendly. customers should be able to login, add stuff to cart and pay. we'll also need some kind of admin so my team can add products. maybe an app later?? need it asap because we're launching around diwali. budget is flexible, we'll see. also shipping stuff, whatever is standard. let me know`;

export interface BriefTemplate {
  id: string;
  title: string;
  blurb: string;
  tags: string[];
  text: string;
}

export const TEMPLATES: BriefTemplate[] = [
  {
    id: 'ecommerce',
    title: 'E-commerce store',
    blurb: 'A messy “we want to sell online” request, the most common kind.',
    tags: ['Shop', 'Payments', 'Admin'],
    text: EXAMPLE_REQUEST,
  },
  {
    id: 'landing',
    title: 'Startup landing page',
    blurb: 'Waitlist page with a premium look and a tight deadline.',
    tags: ['Marketing', 'Waitlist'],
    text: 'Landing page for our fintech startup called Finwise with a waitlist form and email notifications. It should look premium and clean. Around ₹25,000. Need it in 2 weeks. SEO is important. Maybe a blog later.',
  },
  {
    id: 'booking',
    title: 'Appointment booking site',
    blurb: 'Clinics, salons and studios: bookings, reminders and deposits.',
    tags: ['Booking', 'SMS', 'Payments'],
    text: 'We run a dental clinic called SmileCare and want an appointment booking website. Patients should be able to book online, get SMS reminders and pay a deposit. Something simple and trustworthy. Budget is flexible.',
  },
  {
    id: 'mobile',
    title: 'Mobile app MVP',
    blurb: 'Android and iOS app with accounts and a small ops dashboard.',
    tags: ['Mobile', 'Dashboard'],
    text: 'Looking for a mobile app (Android and iOS) for our home-cooked meals delivery in Pune. Customers log in with phone OTP, browse chefs, place orders and pay with UPI. Chefs need a dashboard to accept orders. We want it clean and fast. Budget ₹2,50,000 to ₹3,00,000. Need a beta in 3 months. Flutter preferred.',
  },
  {
    id: 'dashboard',
    title: 'Internal analytics dashboard',
    blurb: 'Reports, charts and CSV export for an ops team.',
    tags: ['Analytics', 'Internal'],
    text: 'Internal analytics dashboard for our logistics team: reports on delivery delays, charts, CSV export, login for 15 staff. Python backend preferred. Budget ₹1,20,000. Deadline 15 Jan. Should be easy to use.',
  },
];
