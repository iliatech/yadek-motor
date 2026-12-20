import { createFileRoute } from "@tanstack/react-router";
import { Header } from "@/components/site/Header";
import { Hero } from "@/components/site/Hero";
import { Categories } from "@/components/site/Categories";
import { FeaturedProducts } from "@/components/site/FeaturedProducts";
import { WhyUs } from "@/components/site/WhyUs";
import { CtaSection } from "@/components/site/CtaSection";
import { Footer } from "@/components/site/Footer";

const title = "????? ???? ??????? | ??????? ????? ??????????";

const description =
  "???? ?????? ????? ? ????? ???? ??????????? ??? ????? ???? ?????? ???? ????? ? ????? ?????.";

export const Route = createFileRoute("/index/backup")({
  head: () => ({
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:type", content: "website" },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
    ],
  }),

  component: Index,
});

function Index() {
  return (
    <div className="min-h-screen bg-background">
      <Header />
      <Hero />
      <Categories />
      <FeaturedProducts />
      <WhyUs />
      <CtaSection />
      <Footer />
    </div>
  );
}